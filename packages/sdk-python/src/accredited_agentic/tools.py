"""Tool Registry helpers: look up what static analysis found in an MCP server's published package, check a
signed assessment offline, and evaluate a capability policy that you write.

What these do not do: they do not change what the Accredited Agentic gateway allows, and they do not make
a tool safe. An assessment is evidence about one package file. The policy is yours and runs where you call
it; an assessment can only ever add reasons to refuse, never remove one.

Standard library only. Signatures are checked with the verify-only Ed25519 in :mod:`._reports`.
"""

from __future__ import annotations

import base64
import binascii
import json
import math
import re
import urllib.parse
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Mapping, Optional

from ._client import AccreditedError
from ._reports import _request, ed25519_verify

__all__ = [
    "TOOL_ASSESSMENT_PAYLOAD_TYPE",
    "TOOL_ASSESSMENT_PREDICATE_TYPE",
    "TOOL_ASSESSMENT_STATEMENT_TYPE",
    "TOOL_CAPABILITIES",
    "TOOL_RISKY_COMBINATIONS",
    "ToolPolicyDecision",
    "ToolVerification",
    "evaluate_tool_policy",
    "fetch_tool_assessment",
    "fetch_tool_registry_keys",
    "lookup_tool_assessments",
    "risky_tool_combinations",
    "verify_tool_assessment",
]

TOOL_ASSESSMENT_PAYLOAD_TYPE = "application/vnd.in-toto+json"
TOOL_ASSESSMENT_STATEMENT_TYPE = "https://in-toto.io/Statement/v1"
TOOL_ASSESSMENT_PREDICATE_TYPE = "https://accreditedagentic.com/attestations/tool-assessment/v1"

#: Taxonomy 1.0.0. A policy that names anything else is refused, so a typing mistake cannot pass quietly.
TOOL_CAPABILITIES = (
    "READ_PUBLIC_DATA",
    "READ_PRIVATE_DATA",
    "READ_LOCAL_FILES",
    "READ_UNTRUSTED_CONTENT",
    "WRITE_LOCAL_DATA",
    "WRITE_EXTERNAL_DATA",
    "DELETE_DATA",
    "ACCESS_NETWORK",
    "ACCESS_DATABASE",
    "SEND_EXTERNAL_COMMUNICATION",
    "TRANSMIT_SENSITIVE_DATA",
    "ACCESS_ENVIRONMENT",
    "ACCESS_CREDENTIALS",
    "EXECUTE_COMMANDS",
    "EXECUTE_CODE",
    "SPEND_MONEY",
    "INITIATE_FINANCIAL_TRANSACTION",
    "MODIFY_INFRASTRUCTURE",
    "ACCESS_ADMINISTRATIVE_FUNCTIONS",
    "DELEGATE_AUTHORITY",
)

#: Capabilities worth knowing about together. Informational: they decide nothing by themselves.
TOOL_RISKY_COMBINATIONS: List[Dict[str, Any]] = [
    {
        "id": "untrusted-content-with-exfiltration-path",
        "all": ["READ_UNTRUSTED_CONTENT"],
        "any": ["ACCESS_CREDENTIALS", "READ_LOCAL_FILES", "READ_PRIVATE_DATA", "ACCESS_DATABASE"],
        "why": "Content from outside can carry instructions, and the same agent can read private data. "
        "If it can also reach the network, the data can leave.",
    },
    {
        "id": "untrusted-content-with-execution",
        "all": ["READ_UNTRUSTED_CONTENT"],
        "any": ["EXECUTE_COMMANDS", "EXECUTE_CODE"],
        "why": "Content from outside can carry instructions, and the same agent can run commands or code.",
    },
    {
        "id": "untrusted-content-with-money",
        "all": ["READ_UNTRUSTED_CONTENT"],
        "any": ["SPEND_MONEY", "INITIATE_FINANCIAL_TRANSACTION"],
        "why": "Content from outside can carry instructions, and the same agent can move money.",
    },
    {
        "id": "untrusted-content-with-destruction",
        "all": ["READ_UNTRUSTED_CONTENT"],
        "any": ["DELETE_DATA", "MODIFY_INFRASTRUCTURE"],
        "why": "Content from outside can carry instructions, and the same agent can delete data or change "
        "infrastructure.",
    },
]

_POLICY_NOTE = (
    "This is your policy applied to a static assessment of one package file. \"allow\" means the policy found "
    "no reason to refuse; it does not mean the tool is safe."
)
_LEVELS = ("L0", "L1", "L2", "L3")
_RANK = {"allow": 0, "approval": 1, "deny": 2}
_SHA256 = re.compile(r"[0-9a-f]{64}")


# ---- Verification -----------------------------------------------------------------------------------


@dataclass(frozen=True)
class ToolVerification:
    """The answer of :func:`verify_tool_assessment`.

    ``reason`` is one of ``ok``, ``malformed``, ``wrong_payload_type``, ``unknown_key``, ``bad_signature``,
    ``wrong_statement_type``, ``digest_mismatch``. ``record`` and ``subject`` are set only when ``valid``.
    """

    valid: bool
    reason: str
    key_id: Optional[str] = None
    record: Optional[Dict[str, Any]] = None
    subject: Optional[Dict[str, str]] = None


def _b64(text: Any) -> Optional[bytes]:
    if not isinstance(text, str) or not re.fullmatch(r"[A-Za-z0-9+/]*={0,2}", text) or len(text) % 4:
        return None
    try:
        return base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        return None


def _pae(payload_type: str, payload: bytes) -> bytes:
    kind = payload_type.encode("utf-8")
    return b"DSSEv1 %d %s %d %s" % (len(kind), kind, len(payload), payload)


def verify_tool_assessment(
    envelope: Any, public_keys: Mapping[str, str], *, expect_sha256: Optional[str] = None
) -> ToolVerification:
    """Check a signed tool assessment against public keys you already hold (key id → base64 of the
    32-byte Ed25519 key). Nothing is fetched. Pass ``expect_sha256`` to also require that the assessment is
    about the file you actually have.

    A valid result shows who issued the record and that it has not been changed. It does not show that the
    findings are complete or correct, and it cannot show that the assessment was later withdrawn: ask the
    registry for that (``fetch_tool_assessment(id)["status"]``).
    """
    if (
        not isinstance(envelope, Mapping)
        or not isinstance(envelope.get("payload"), str)
        or not envelope["payload"]
        or not isinstance(envelope.get("signatures"), (list, tuple))
    ):
        return ToolVerification(False, "malformed")
    if envelope.get("payloadType") != TOOL_ASSESSMENT_PAYLOAD_TYPE:
        return ToolVerification(False, "wrong_payload_type")
    payload = _b64(envelope["payload"])
    if payload is None:
        return ToolVerification(False, "malformed")
    message = _pae(TOOL_ASSESSMENT_PAYLOAD_TYPE, payload)
    keys = public_keys if isinstance(public_keys, Mapping) else {}
    known: Optional[str] = None
    good: Optional[str] = None
    for s in list(envelope["signatures"])[:8]:
        if not isinstance(s, Mapping):
            continue
        key_id, sig = s.get("keyid"), s.get("sig")
        if not isinstance(key_id, str) or not key_id or not isinstance(sig, str) or not sig:
            continue
        key = keys.get(key_id)
        if not isinstance(key, str) or not key:
            continue
        known = key_id
        key_bytes, sig_bytes = _b64(key), _b64(sig)
        if key_bytes is None or sig_bytes is None:
            continue
        if ed25519_verify(key_bytes, message, sig_bytes):
            good = key_id
            break
    if good is None:
        return ToolVerification(False, "bad_signature" if known else "unknown_key", known)
    try:
        statement = json.loads(payload.decode("utf-8"))
    except (ValueError, RecursionError):
        return ToolVerification(False, "malformed", good)
    if (
        not isinstance(statement, dict)
        or statement.get("_type") != TOOL_ASSESSMENT_STATEMENT_TYPE
        or statement.get("predicateType") != TOOL_ASSESSMENT_PREDICATE_TYPE
        or not isinstance(statement.get("predicate"), dict)
    ):
        return ToolVerification(False, "wrong_statement_type", good)
    subjects = statement.get("subject")
    first = subjects[0] if isinstance(subjects, list) and subjects else None
    digest = first.get("digest") if isinstance(first, dict) else None
    sha256 = digest.get("sha256") if isinstance(digest, dict) else None
    if not isinstance(first, dict) or not isinstance(sha256, str) or not _SHA256.fullmatch(sha256):
        return ToolVerification(False, "malformed", good)
    if expect_sha256 is not None and str(expect_sha256).lower() != sha256:
        return ToolVerification(False, "digest_mismatch", good)
    return ToolVerification(
        True, "ok", good, statement["predicate"], {"name": str(first.get("name") or ""), "sha256": sha256}
    )


# ---- Policy -----------------------------------------------------------------------------------------


@dataclass(frozen=True)
class ToolPolicyDecision:
    """The answer of :func:`evaluate_tool_policy`.

    ``outcome`` is the strictest outcome among ``reasons``: ``allow``, ``approval`` or ``deny``. Each reason
    is a dict with ``code``, ``outcome``, ``message`` and, for a capability rule, ``capability``.
    ``allow`` means your policy found no reason to refuse in this assessment. It does not mean the tool is
    safe.
    """

    outcome: str
    reasons: List[Dict[str, str]] = field(default_factory=list)
    note: str = _POLICY_NOTE


_POLICY_KEYS = {
    "deny",
    "require_approval",
    "on_unknown",
    "on_missing",
    "require_verified",
    "require_complete_coverage",
    "min_evidence_level",
    "max_age_days",
}
_CAMEL = {
    "requireApproval": "require_approval",
    "onUnknown": "on_unknown",
    "onMissing": "on_missing",
    "requireVerified": "require_verified",
    "requireCompleteCoverage": "require_complete_coverage",
    "minEvidenceLevel": "min_evidence_level",
    "maxAgeDays": "max_age_days",
}


def _bad(message: str) -> AccreditedError:
    return AccreditedError(message, "INVALID_POLICY", 0)


def _check_policy(policy: Any) -> Dict[str, Any]:
    if not isinstance(policy, Mapping):
        raise _bad("The policy must be a mapping.")
    # The same policy file works for both SDKs and the command line: camelCase names are accepted too.
    out: Dict[str, Any] = {}
    for key, value in policy.items():
        name = _CAMEL.get(key, key)
        if name not in _POLICY_KEYS:
            raise _bad(f"The policy has no setting called {str(key)[:60]!r}.")
        out[name] = value
    for name in ("deny", "require_approval"):
        value = out.get(name)
        if value is None:
            continue
        if not isinstance(value, (list, tuple)):
            raise _bad(f"{name} must be a list of capability ids.")
        for capability in value:
            if capability not in TOOL_CAPABILITIES:
                raise _bad(f"{name} names {str(capability)[:60]!r}, which is not a capability in the taxonomy.")
    for name, allowed in (
        ("on_unknown", ("approval", "present", "ignore")),
        ("on_missing", ("deny", "approval", "allow")),
        ("min_evidence_level", _LEVELS),
    ):
        if out.get(name) is not None and out[name] not in allowed:
            raise _bad(f"{name} must be one of: {', '.join(allowed)}.")
    age = out.get("max_age_days")
    if age is not None and (
        isinstance(age, bool) or not isinstance(age, (int, float)) or not math.isfinite(age) or age <= 0
    ):
        raise _bad("max_age_days must be a positive number.")
    return out


def _parse_time(text: Any) -> Optional[datetime]:
    if not isinstance(text, str):
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def evaluate_tool_policy(
    assessment: Optional[Mapping[str, Any]],
    policy: Mapping[str, Any],
    *,
    verified: Optional[ToolVerification] = None,
    expect_version: Optional[str] = None,
    expect_sha256: Optional[str] = None,
    now: Optional[datetime] = None,
) -> ToolPolicyDecision:
    """Apply your policy to an assessment (or to ``None`` when there is none). Pure: nothing is fetched,
    nothing is enforced. Your code acts on the outcome.

    Policy settings (all optional):

    - ``deny``: capabilities you do not accept. Found (present or conditional) → deny.
    - ``require_approval``: capabilities a person must approve. Found → approval.
    - ``on_unknown``: what an ``unknown`` or ``not_assessed`` result means for a capability you listed.
      ``approval`` (default), ``present`` (treat as found) or ``ignore``.
    - ``on_missing``: what to do with no usable assessment (none, withdrawn, too old, another version or
      file, or failing a requirement below). ``deny`` (default), ``approval`` or ``allow``.
    - ``require_verified``: require that ``verified`` was passed and is valid.
    - ``require_complete_coverage``: require that every source file was analyzed.
    - ``min_evidence_level``: ``L0`` to ``L3``. Only L0 and L1 exist today.
    - ``max_age_days``: an older assessment counts as missing.

    Every rule can only make the outcome stricter. There is no rule by which an assessment turns a refusal
    into an allow.
    """
    p = _check_policy(policy)
    reasons: List[Dict[str, str]] = []
    on_missing = p.get("on_missing") or "deny"

    def missing(code: str, message: str) -> None:
        reasons.append({"code": code, "outcome": on_missing, "message": message})

    def decide() -> ToolPolicyDecision:
        worst = "allow"
        for r in reasons:
            if _RANK[r["outcome"]] > _RANK[worst]:
                worst = r["outcome"]
        return ToolPolicyDecision(worst, reasons)

    record = assessment.get("record") if isinstance(assessment, Mapping) else None
    analysis = record.get("analysis") if isinstance(record, Mapping) else None
    capabilities = analysis.get("capabilities") if isinstance(analysis, Mapping) else None
    if not isinstance(assessment, Mapping) or not isinstance(capabilities, (list, tuple)):
        missing("no_assessment", "There is no assessment of this tool. That says nothing about it either way.")
        return decide()
    assert isinstance(record, Mapping) and isinstance(analysis, Mapping)

    if assessment.get("status") == "revoked":
        revocation = assessment.get("revocation")
        why = revocation.get("reason") if isinstance(revocation, Mapping) else None
        missing("revoked", f"The assessment was withdrawn: {why}" if why else "The assessment was withdrawn.")
    if expect_version is not None and assessment.get("version") != expect_version:
        missing(
            "version_mismatch",
            f"The assessment is of version {assessment.get('version')}, not {expect_version}.",
        )
    if expect_sha256 is not None and str(assessment.get("artifactSha256")).lower() != str(expect_sha256).lower():
        missing("artifact_mismatch", "The assessment is of a different file than the one expected.")
    max_age = p.get("max_age_days")
    if max_age is not None:
        made = _parse_time(assessment.get("createdAt"))
        current = now or datetime.now(timezone.utc)
        if current.tzinfo is None:
            current = current.replace(tzinfo=timezone.utc)
        if made is None or (current - made).total_seconds() / 86400 > max_age:
            missing("stale", f"The assessment is older than {max_age} days.")
    if p.get("require_verified"):
        ok = (
            isinstance(verified, ToolVerification)
            and verified.valid is True
            and (verified.record or {}).get("id") == assessment.get("id")
            and (verified.subject or {}).get("sha256") == assessment.get("artifactSha256")
        )
        if not ok:
            missing(
                "not_verified",
                f"The assessment's signature did not verify ({verified.reason})."
                if isinstance(verified, ToolVerification) and not verified.valid
                else "No valid signature check for this assessment was supplied.",
            )
    coverage = analysis.get("coverage")
    if p.get("require_complete_coverage") and not (isinstance(coverage, Mapping) and coverage.get("complete") is True):
        missing("incomplete_coverage", "The analysis did not cover the whole package.")
    minimum = p.get("min_evidence_level")
    if minimum is not None:
        levels = record.get("evidenceLevels")
        best = max([_LEVELS.index(x) for x in levels if x in _LEVELS] or [-1]) if isinstance(levels, list) else -1
        if best < _LEVELS.index(minimum):
            missing("evidence_level", f"The assessment's evidence does not reach {minimum}.")

    states: Dict[str, str] = {}
    for c in capabilities:
        if isinstance(c, Mapping) and isinstance(c.get("capability"), str):
            states[c["capability"]] = str(c.get("state"))
    on_unknown = p.get("on_unknown") or "approval"
    seen = set()
    for name, outcome, code in (
        ("deny", "deny", "denied_capability"),
        ("require_approval", "approval", "approval_capability"),
    ):
        for capability in p.get(name) or ():
            if capability in seen:  # deny is read first, so it wins over require_approval
                continue
            seen.add(capability)
            state = states.get(capability, "not_assessed")
            found = state in ("present", "conditional")
            if found or (state != "absent_in_scope" and on_unknown == "present"):
                if found:
                    extra = " (behind a condition in the code)" if state == "conditional" else ""
                    message = f"{capability} was found{extra}."
                else:
                    message = f"{capability} could not be ruled out ({state}), and the policy treats that as found."
                reasons.append({"code": code, "outcome": outcome, "capability": capability, "message": message})
            elif state != "absent_in_scope" and on_unknown == "approval":
                reasons.append(
                    {
                        "code": "unknown_capability",
                        "outcome": "approval",
                        "capability": capability,
                        "message": f"{capability} could not be ruled out ({state}).",
                    }
                )
    return decide()


def risky_tool_combinations(assessments: Iterable[Optional[Mapping[str, Any]]]) -> List[Dict[str, Any]]:
    """The combinations that the capabilities found across a set of tools add up to: for example one tool
    that reads untrusted content and another that reads credentials, given to the same agent. Informational.
    """
    found = set()
    for a in assessments:
        record = a.get("record") if isinstance(a, Mapping) else None
        analysis = record.get("analysis") if isinstance(record, Mapping) else None
        capabilities = analysis.get("capabilities") if isinstance(analysis, Mapping) else None
        for c in capabilities if isinstance(capabilities, (list, tuple)) else ():
            if isinstance(c, Mapping) and c.get("state") in ("present", "conditional"):
                found.add(str(c.get("capability")))
    out = []
    for r in TOOL_RISKY_COMBINATIONS:
        if all(c in found for c in r["all"]) and any(c in found for c in r["any"]):
            out.append(
                {"id": r["id"], "why": r["why"], "capabilities": r["all"] + [c for c in r["any"] if c in found]}
            )
    return out


# ---- Registry (public, read-only, no key) -----------------------------------------------------------

_PACKAGE = re.compile(r"(npm|pypi):[A-Za-z0-9@][A-Za-z0-9@._~/-]{0,213}")


def lookup_tool_assessments(
    *,
    package: Optional[str] = None,
    version: Optional[str] = None,
    sha256: Optional[str] = None,
    base_url: Optional[str] = None,
    timeout: float = 10.0,
) -> List[Dict[str, Any]]:
    """The registry's assessments of a package (``npm:name`` or ``pypi:name``, optionally one version) or
    of a file by its SHA-256, newest first. An empty list means none exists, which says nothing about the
    package.
    """
    if (package is None) == (sha256 is None):
        raise AccreditedError("Give either package or sha256.", "INVALID_INPUT", 0)
    if sha256 is not None:
        if not isinstance(sha256, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", sha256):
            raise AccreditedError("sha256 must be 64 hexadecimal characters.", "INVALID_INPUT", 0)
        params = {"sha256": sha256.lower()}
    else:
        if not isinstance(package, str) or not _PACKAGE.fullmatch(package):
            raise AccreditedError("package must look like npm:name or pypi:name.", "INVALID_INPUT", 0)
        params = {"package": package}
        if version is not None:
            params["version"] = str(version)
    body = _request("GET", "/tools/lookup?" + urllib.parse.urlencode(params), None, base_url, timeout)
    found = body.get("assessments")
    if not isinstance(found, list):
        raise AccreditedError("The server's answer is not a lookup result.", "INVALID_RESPONSE", 200)
    return found


def fetch_tool_assessment(
    assessment_id: str, *, base_url: Optional[str] = None, timeout: float = 10.0
) -> Dict[str, Any]:
    """One full assessment: the record, its signed envelope and the registry's current status for it."""
    if not isinstance(assessment_id, str) or not re.fullmatch(r"ta_[0-9a-f]{24}", assessment_id):
        raise AccreditedError("That is not a tool assessment id.", "INVALID_INPUT", 0)
    body = _request("GET", f"/tools/assessments/{assessment_id}", None, base_url, timeout)
    if (
        body.get("id") != assessment_id  # a different assessment than the one asked for is not an answer
        or not isinstance(body.get("record"), dict)
        or body.get("status") not in ("current", "superseded", "revoked")
    ):
        raise AccreditedError("The server's answer is not a tool assessment.", "INVALID_RESPONSE", 200)
    return body


def fetch_tool_registry_keys(*, base_url: Optional[str] = None, timeout: float = 10.0) -> Dict[str, Any]:
    """The registry's public signing keys: ``{"keys": {key id: base64 key}, "development": bool}``.

    ``keys`` is the shape :func:`verify_tool_assessment` takes. Store it: keys you fetched earlier, or got
    through another channel, are what make a later check independent of the server that hands out
    assessments. ``development`` is true when any key is a test key, whose signatures prove nothing.
    """
    body = _request("GET", "/tools/keys", None, base_url, timeout)
    listed = body.get("keys")
    if not isinstance(listed, list) or not all(
        isinstance(k, dict)
        and isinstance(k.get("keyId"), str)
        and k["keyId"]
        and isinstance(k.get("publicKey"), str)
        and k["publicKey"]
        for k in listed
    ):
        raise AccreditedError("The server's answer is not a key list.", "INVALID_RESPONSE", 200)
    return {
        "keys": {k["keyId"]: k["publicKey"] for k in listed},
        "development": any(k.get("development") is True for k in listed),
    }
