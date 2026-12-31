"""Tool Registry helpers: offline verification of a signed tool assessment, the capability policy,
combinations, and the registry calls.

The vector in tests/tools/vectors/tool-assessment-vectors.json is produced by the scanner's own signer
(scripts/tool-vectors.mts). The TypeScript SDK reads the same file, so both are held to the same bytes.
"""

from __future__ import annotations

import base64
import copy
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest
from support import Stub

from accredited_agentic import AccreditedError
from accredited_agentic import tools as t

VECTORS_FILE = Path(__file__).resolve().parents[3] / "tests" / "tools" / "vectors" / "tool-assessment-vectors.json"
pytestmark = pytest.mark.skipif(not VECTORS_FILE.exists(), reason="the shared vectors live in the monorepo")
V = json.loads(VECTORS_FILE.read_text(encoding="utf-8")) if VECTORS_FILE.exists() else None

if V:
    KEYS, KEY_ID, SHA, ASSESSMENT = V["publicKeys"], V["keyId"], V["sha256"], V["assessment"]
    ENVELOPE = ASSESSMENT["envelope"]
OTHER_KEY = base64.b64encode(bytes([7]) * 32).decode()
NOW = datetime(2026, 12, 10, tzinfo=timezone.utc)


def b64(value) -> str:
    return base64.b64encode(json.dumps(value).encode("utf-8")).decode()


def assessment_with(states=None, **patch):
    a = copy.deepcopy(ASSESSMENT)
    states = states or {}
    a["record"]["analysis"]["capabilities"] = [
        {"capability": c, "state": states.get(c, "absent_in_scope")} for c in t.TOOL_CAPABILITIES
    ]
    a.update(patch)
    return a


def codes(decision):
    return [r["code"] for r in decision.reasons]


def code_of(call) -> str:
    with pytest.raises(AccreditedError) as caught:
        call()
    return caught.value.code


@pytest.fixture
def serve():
    made = []

    def make(*answers):
        s = Stub(list(answers))
        made.append(s)
        return s

    yield make
    for s in made:
        s.close()


# ---- the copies match the vector ---------------------------------------------------------------------


def test_the_capability_list_matches_the_taxonomy_in_the_vector():
    assert [c["capability"] for c in ASSESSMENT["record"]["analysis"]["capabilities"]] == list(t.TOOL_CAPABILITIES)
    assert len(t.TOOL_CAPABILITIES) == 20
    for r in t.TOOL_RISKY_COMBINATIONS:
        assert set(r["all"]) | set(r["any"]) <= set(t.TOOL_CAPABILITIES)


# ---- verification ------------------------------------------------------------------------------------


def test_accepts_the_shared_vector():
    result = t.verify_tool_assessment(ENVELOPE, KEYS, expect_sha256=SHA.upper())
    assert (result.valid, result.reason, result.key_id) == (True, "ok", KEY_ID)
    assert result.record["id"] == ASSESSMENT["id"]
    assert result.subject == {"name": "pkg:npm/example-mcp-server@1.2.3", "sha256": SHA}
    assert "café" in result.record["analysis"]["limitations"][0]


def test_rejects_a_changed_payload_a_changed_signature_and_another_key():
    statement = json.loads(base64.b64decode(ENVELOPE["payload"]))
    statement["predicate"]["analysis"]["capabilities"][0]["state"] = "absent_in_scope"
    edited = {**ENVELOPE, "payload": b64(statement)}
    result = t.verify_tool_assessment(edited, KEYS)
    assert (result.valid, result.reason, result.record) == (False, "bad_signature", None)

    sig = bytearray(base64.b64decode(ENVELOPE["signatures"][0]["sig"]))
    sig[0] ^= 1
    resigned = {**ENVELOPE, "signatures": [{"keyid": KEY_ID, "sig": base64.b64encode(bytes(sig)).decode()}]}
    assert t.verify_tool_assessment(resigned, KEYS).reason == "bad_signature"
    assert t.verify_tool_assessment(ENVELOPE, {KEY_ID: OTHER_KEY}).reason == "bad_signature"


def test_unknown_key_and_never_a_key_from_the_envelope():
    assert t.verify_tool_assessment(ENVELOPE, {}).reason == "unknown_key"
    assert t.verify_tool_assessment(ENVELOPE, {"another-key": KEYS[KEY_ID]}).reason == "unknown_key"
    assert t.verify_tool_assessment({**ENVELOPE, "publicKeys": KEYS, "keys": KEYS}, {}).reason == "unknown_key"
    assert t.verify_tool_assessment(ENVELOPE, None).reason == "unknown_key"


def test_requires_the_file_hash_you_expect():
    assert t.verify_tool_assessment(ENVELOPE, KEYS, expect_sha256="c" * 64).reason == "digest_mismatch"


def test_shape_problems():
    for bad in (None, "text", [], {}, {**ENVELOPE, "payload": ""}, {**ENVELOPE, "signatures": "x"}):
        assert t.verify_tool_assessment(bad, KEYS).reason == "malformed"
    assert t.verify_tool_assessment({**ENVELOPE, "payload": "!!!!"}, KEYS).reason == "malformed"
    assert t.verify_tool_assessment({**ENVELOPE, "payloadType": "text/plain"}, KEYS).reason == "wrong_payload_type"
    junk = {**ENVELOPE, "signatures": [None, {"keyid": 1}, {"keyid": KEY_ID, "sig": "***"}]}
    assert t.verify_tool_assessment(junk, KEYS).reason == "bad_signature"
    assert t.verify_tool_assessment(ENVELOPE, {KEY_ID: "not base64!"}).reason == "bad_signature"


def test_refuses_a_signed_statement_that_is_not_a_tool_assessment(monkeypatch):
    # The signature check is replaced so that the statement checks behind it can be reached.
    monkeypatch.setattr(t, "ed25519_verify", lambda *_: True)
    good = json.loads(base64.b64decode(ENVELOPE["payload"]))

    def check(statement) -> str:
        return t.verify_tool_assessment({**ENVELOPE, "payload": b64(statement)}, KEYS).reason

    assert check(good) == "ok"
    assert check({**good, "predicateType": "https://slsa.dev/provenance/v1"}) == "wrong_statement_type"
    assert check({**good, "_type": "something else"}) == "wrong_statement_type"
    assert check({**good, "predicate": None}) == "wrong_statement_type"
    assert check([1]) == "wrong_statement_type"
    assert check({**good, "subject": []}) == "malformed"
    assert check({**good, "subject": [{"name": "x", "digest": {"sha256": "short"}}]}) == "malformed"
    raw = base64.b64encode(b"not json").decode()
    assert t.verify_tool_assessment({**ENVELOPE, "payload": raw}, KEYS).reason == "malformed"


# ---- policy ------------------------------------------------------------------------------------------


def test_allows_when_nothing_listed_was_found_and_says_what_allow_does_not_mean():
    d = t.evaluate_tool_policy(assessment_with({"ACCESS_NETWORK": "present"}), {"deny": ["EXECUTE_COMMANDS"]})
    assert (d.outcome, d.reasons) == ("allow", [])
    assert "does not mean the tool is safe" in d.note


def test_deny_approval_and_deny_wins():
    a = assessment_with({"EXECUTE_COMMANDS": "present", "DELETE_DATA": "conditional"})
    d = t.evaluate_tool_policy(a, {"require_approval": ["DELETE_DATA"]})
    assert (d.outcome, codes(d), d.reasons[0]["capability"]) == ("approval", ["approval_capability"], "DELETE_DATA")
    assert "behind a condition" in d.reasons[0]["message"]
    both = t.evaluate_tool_policy(
        a, {"deny": ["EXECUTE_COMMANDS"], "requireApproval": ["DELETE_DATA", "EXECUTE_COMMANDS"]}
    )
    assert (both.outcome, codes(both)) == ("deny", ["denied_capability", "approval_capability"])


def test_unknown_and_not_assessed_are_never_read_as_no():
    a = assessment_with({"SPEND_MONEY": "unknown", "READ_PRIVATE_DATA": "not_assessed"})
    policy = {"deny": ["SPEND_MONEY", "READ_PRIVATE_DATA"]}
    d = t.evaluate_tool_policy(a, policy)
    assert (d.outcome, codes(d)) == ("approval", ["unknown_capability", "unknown_capability"])
    assert t.evaluate_tool_policy(a, {**policy, "on_unknown": "present"}).outcome == "deny"
    assert t.evaluate_tool_policy(a, {**policy, "onUnknown": "ignore"}).outcome == "allow"
    a["record"]["analysis"]["capabilities"] = []
    d = t.evaluate_tool_policy(a, {"require_approval": ["SPEND_MONEY"], "on_unknown": "present"})
    assert (d.outcome, codes(d)) == ("approval", ["approval_capability"])


def test_no_assessment_is_a_reason_to_refuse_unless_you_say_otherwise():
    for none in (None, {}, {"record": {}}, {"record": {"analysis": {}}}, "text"):
        d = t.evaluate_tool_policy(none, {})
        assert (d.outcome, codes(d)) == ("deny", ["no_assessment"])
    assert t.evaluate_tool_policy(None, {"on_missing": "approval"}).outcome == "approval"
    assert t.evaluate_tool_policy(None, {"on_missing": "allow"}).outcome == "allow"


def test_withdrawn_stale_or_mismatched_counts_as_missing():
    clean = assessment_with()
    d = t.evaluate_tool_policy(assessment_with(status="revoked", revocation={"reason": "wrong finding"}), {})
    assert d.outcome == "deny" and "wrong finding" in d.reasons[0]["message"]
    assert codes(t.evaluate_tool_policy(assessment_with(status="revoked"), {})) == ["revoked"]

    assert t.evaluate_tool_policy(clean, {"max_age_days": 30}, now=NOW).outcome == "allow"
    assert codes(t.evaluate_tool_policy(clean, {"max_age_days": 5}, now=NOW)) == ["stale"]
    assert codes(t.evaluate_tool_policy(clean, {"max_age_days": 5}, now=NOW.replace(tzinfo=None))) == ["stale"]
    assert codes(t.evaluate_tool_policy({**clean, "createdAt": "when?"}, {"max_age_days": 5}, now=NOW)) == ["stale"]
    assert codes(t.evaluate_tool_policy({**clean, "createdAt": None}, {"max_age_days": 5}, now=NOW)) == ["stale"]
    naive = {**clean, "createdAt": "2026-12-09T00:00:00"}
    assert t.evaluate_tool_policy(naive, {"max_age_days": 5}, now=NOW).outcome == "allow"
    assert t.evaluate_tool_policy(clean, {"max_age_days": 100_000}).outcome == "allow"

    assert codes(t.evaluate_tool_policy(clean, {}, expect_version="2.0.0")) == ["version_mismatch"]
    assert t.evaluate_tool_policy(clean, {}, expect_version="1.2.3", expect_sha256=SHA.upper()).outcome == "allow"
    assert codes(t.evaluate_tool_policy(clean, {}, expect_sha256="d" * 64)) == ["artifact_mismatch"]


def test_evidence_requirements():
    a = copy.deepcopy(ASSESSMENT)
    verified = t.verify_tool_assessment(a["envelope"], KEYS)
    assert t.evaluate_tool_policy(a, {"require_verified": True}, verified=verified).outcome == "allow"
    assert codes(t.evaluate_tool_policy(a, {"require_verified": True})) == ["not_verified"]
    failed = t.verify_tool_assessment(a["envelope"], {})
    d = t.evaluate_tool_policy(a, {"require_verified": True}, verified=failed)
    assert "unknown_key" in d.reasons[0]["message"]
    other = {**a, "id": "ta_ffffffffffffffffffffffff"}
    assert codes(t.evaluate_tool_policy(other, {"require_verified": True}, verified=verified)) == ["not_verified"]
    moved = {**a, "artifactSha256": "e" * 64}
    assert codes(t.evaluate_tool_policy(moved, {"require_verified": True}, verified=verified)) == ["not_verified"]

    ok = t.evaluate_tool_policy(a, {"require_complete_coverage": True, "min_evidence_level": "L1"})
    assert ok.outcome == "allow"
    a["record"]["analysis"]["coverage"]["complete"] = False
    d = t.evaluate_tool_policy(a, {"require_complete_coverage": True, "min_evidence_level": "L2"})
    assert codes(d) == ["incomplete_coverage", "evidence_level"]
    a["record"]["evidenceLevels"] = None
    assert codes(t.evaluate_tool_policy(a, {"min_evidence_level": "L0"})) == ["evidence_level"]


def test_no_rule_loosens():
    a = assessment_with({"EXECUTE_COMMANDS": "present", "DELETE_DATA": "unknown"}, status="revoked")
    base = {"deny": ["EXECUTE_COMMANDS"], "on_missing": "approval"}
    rank = {"allow": 0, "approval": 1, "deny": 2}
    start = rank[t.evaluate_tool_policy(a, base).outcome]
    for extra in (
        {"require_approval": ["DELETE_DATA"]},
        {"require_complete_coverage": True},
        {"min_evidence_level": "L3"},
        {"max_age_days": 1},
        {"require_verified": True},
    ):
        assert rank[t.evaluate_tool_policy(a, {**base, **extra}).outcome] >= start


def test_a_policy_with_a_mistake_is_refused_not_ignored():
    a = assessment_with()
    for bad in (
        {"deny": ["EXECUTE_COMMAND"]},
        {"deny": "EXECUTE_COMMANDS"},
        {"require_approval": [42]},
        {"on_unknown": "allow"},
        {"on_missing": "ignore"},
        {"min_evidence_level": "L9"},
        {"max_age_days": 0},
        {"max_age_days": True},
        {"denny": ["EXECUTE_COMMANDS"]},
        None,
    ):
        assert code_of(lambda bad=bad: t.evaluate_tool_policy(a, bad)) == "INVALID_POLICY"
    assert t.evaluate_tool_policy(a, {}).outcome == "allow"


def test_combinations_add_up_across_tools():
    reader = assessment_with({"READ_UNTRUSTED_CONTENT": "present"})
    shell = assessment_with({"EXECUTE_COMMANDS": "conditional", "DELETE_DATA": "unknown"})
    assert t.risky_tool_combinations([reader]) == []
    assert t.risky_tool_combinations([shell, None, {}, {"record": {}}]) == []
    got = t.risky_tool_combinations([reader, shell])
    assert [(r["id"], r["capabilities"]) for r in got] == [
        ("untrusted-content-with-execution", ["READ_UNTRUSTED_CONTENT", "EXECUTE_COMMANDS"])
    ]
    assert [r["id"] for r in t.risky_tool_combinations([ASSESSMENT])] == ["untrusted-content-with-exfiltration-path"]


# ---- registry calls ----------------------------------------------------------------------------------


def test_lookup_by_package_and_by_hash_sends_no_key(serve):
    ref = {"id": ASSESSMENT["id"], "version": "1.2.3", "status": "current"}
    s = serve((200, {"found": True, "assessments": [ref]}))
    assert t.lookup_tool_assessments(package="npm:@scope/name", version="1.2.3", base_url=s.url) == [ref]
    call = s.calls[0]
    assert call["path"] == "/api/v1/tools/lookup?package=npm%3A%40scope%2Fname&version=1.2.3"
    assert call["method"] == "GET"
    assert "authorization" not in call["headers"] and "x-api-key" not in call["headers"]
    t.lookup_tool_assessments(sha256="A" * 64, base_url=s.url)
    assert s.calls[1]["path"] == "/api/v1/tools/lookup?sha256=" + "a" * 64
    none = serve((200, {"found": False, "assessments": []}))
    assert t.lookup_tool_assessments(package="pypi:nothing", base_url=none.url) == []
    wrong = serve((200, {"assessments": "no"}))
    assert code_of(lambda: t.lookup_tool_assessments(package="npm:x", base_url=wrong.url)) == "INVALID_RESPONSE"


def test_input_is_checked_before_anything_is_sent(serve):
    s = serve((200, {}))
    for call in (
        lambda: t.lookup_tool_assessments(base_url=s.url),
        lambda: t.lookup_tool_assessments(package="npm:x", sha256="a" * 64, base_url=s.url),
        lambda: t.lookup_tool_assessments(package="name-only", base_url=s.url),
        lambda: t.lookup_tool_assessments(package="npm:../x?y", base_url=s.url),
        lambda: t.lookup_tool_assessments(sha256="abc", base_url=s.url),
        lambda: t.fetch_tool_assessment("ta_../../keys", base_url=s.url),
        lambda: t.fetch_tool_assessment(7, base_url=s.url),
    ):
        assert code_of(call) == "INVALID_INPUT"
    assert s.calls == []


def test_fetch_assessment_and_refuse_an_answer_about_another(serve):
    s = serve((200, ASSESSMENT))
    got = t.fetch_tool_assessment(ASSESSMENT["id"], base_url=s.url)
    assert s.calls[0]["path"] == "/api/v1/tools/assessments/" + ASSESSMENT["id"]
    assert t.verify_tool_assessment(got["envelope"], KEYS).valid
    for body in (
        {**ASSESSMENT, "id": "ta_ffffffffffffffffffffffff"},
        {**ASSESSMENT, "record": None},
        {**ASSESSMENT, "status": "fine"},
    ):
        s = serve((200, body))
        assert code_of(lambda s=s: t.fetch_tool_assessment(ASSESSMENT["id"], base_url=s.url)) == "INVALID_RESPONSE"


def test_keys_come_in_the_shape_verification_takes(serve):
    s = serve((200, {"keys": [{"keyId": KEY_ID, "algorithm": "ed25519", "publicKey": KEYS[KEY_ID]}]}))
    got = t.fetch_tool_registry_keys(base_url=s.url)
    assert got == {"keys": KEYS, "development": False}
    assert t.verify_tool_assessment(ENVELOPE, got["keys"]).valid
    dev = serve((200, {"keys": [{"keyId": "local-development", "publicKey": OTHER_KEY, "development": True}]}))
    assert t.fetch_tool_registry_keys(base_url=dev.url)["development"] is True
    assert t.fetch_tool_registry_keys(base_url=serve((200, {"keys": []})).url) == {"keys": {}, "development": False}
    for body in ({}, {"keys": [{"keyId": "k"}]}, {"keys": [None]}):
        s = serve((200, body))
        assert code_of(lambda s=s: t.fetch_tool_registry_keys(base_url=s.url)) == "INVALID_RESPONSE"


def test_a_registry_that_is_switched_off_says_so(serve):
    s = serve((503, {"error": {"code": "NOT_CONFIGURED", "message": "The Tool Registry is not switched on."}}))
    with pytest.raises(AccreditedError) as caught:
        t.fetch_tool_registry_keys(base_url=s.url)
    assert (caught.value.code, caught.value.status) == ("NOT_CONFIGURED", 503)
