"""Verifying Accredited Agentic assessment reports.

A report is a signed statement about one exact model revision: what was assessed, when, how, and what was
found. :func:`verify_assessment_report` checks the signature offline, with a public key you already hold.
A valid signature shows who issued the report and that it has not been changed. It does not show that the
model is safe.

Standard library only. Python has no Ed25519 in its standard library, so this module carries a small
verify-only implementation of RFC 8032 (:func:`ed25519_verify`). It handles public data only (a public
key, a message and a signature), so it has no secret to leak and does not need to run in constant time.
It cannot sign. It is checked against the RFC 8032 test vectors and against signatures made and judged by
OpenSSL, including altered and non-canonical ones.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import http.client
import json
import math
import os
import re
import socket
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple, Union

from ._client import DEFAULT_BASE_URL, VERSION, AccreditedError, _api_base, _NoRedirect, _read_body

#: What a valid signature means. Returned with every verification so the result is not over-read.
SIGNATURE_MEANING = (
    "A valid signature shows that this report was issued by the holder of the named key and has not been "
    "changed since. It does not show that the model is safe."
)

#: Every value ``ReportVerification.reason`` can take.
#:
#: - ``ok``                     the signature is valid for the report under the named key.
#: - ``malformed``              the envelope, the signature or the key is not in the expected form.
#: - ``unsupported_algorithm``  the signature is not Ed25519.
#: - ``key_mismatch``           the key named beside the signature is not the one named inside the report.
#: - ``unknown_key``            the key id is not among the keys you supplied.
#: - ``bad_signature``          the signature does not match: the report was changed or another key signed it.
VERIFICATION_REASONS = ("ok", "malformed", "unsupported_algorithm", "key_mismatch", "unknown_key", "bad_signature")

PublicKeys = Union[Mapping[str, Any], Sequence[Mapping[str, Any]]]

# ---- Canonical JSON ----------------------------------------------------------------------------------

_ESCAPES = {'"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t"}
_EXACT_INTEGER = 2**53


def _quote(text: str) -> str:
    """A string as ECMAScript's JSON.stringify writes it."""
    out = ['"']
    i, n = 0, len(text)
    while i < n:
        ch = text[i]
        code = ord(ch)
        if ch in _ESCAPES:
            out.append(_ESCAPES[ch])
        elif code < 0x20:
            out.append(f"\\u{code:04x}")
        elif 0xD800 <= code <= 0xDBFF and i + 1 < n and 0xDC00 <= ord(text[i + 1]) <= 0xDFFF:
            # Two halves of one character: the character itself, as JavaScript would write the pair.
            out.append(chr(0x10000 + ((code - 0xD800) << 10) + (ord(text[i + 1]) - 0xDC00)))
            i += 1
        elif 0xD800 <= code <= 0xDFFF:
            out.append(f"\\u{code:04x}")  # half a pair on its own is written as an escape
        else:
            out.append(ch)
        i += 1
    out.append('"')
    return "".join(out)


def _utf16_order(key: str) -> bytes:
    # JavaScript compares strings by UTF-16 code unit, which differs from code point order above U+FFFF.
    return key.encode("utf-16-be", "surrogatepass")


def _number(value: Union[int, float]) -> str:
    """A number as ECMAScript writes it (Number::toString), so both languages produce the same digits."""
    if isinstance(value, int):
        if abs(value) <= _EXACT_INTEGER:
            return str(value)
        try:
            value = float(value)  # what a JavaScript parser would have read
        except OverflowError:
            raise ValueError("canonical_json: number out of range") from None
    if not math.isfinite(value):
        raise ValueError("canonical_json: non-finite number")
    if value == 0:
        return "0"
    text = repr(value)  # the shortest digits that read back as the same double, as in ECMAScript
    sign = "-" if text[0] == "-" else ""
    mantissa, _, exponent = text.lstrip("-").partition("e")
    whole, _, fraction = mantissa.partition(".")
    digits = whole + fraction
    significant = digits.lstrip("0")
    # The value is 0.<digits> x 10^point.
    point = len(whole) + (int(exponent) if exponent else 0) - (len(digits) - len(significant))
    significant = significant.rstrip("0")
    k = len(significant)
    if k <= point <= 21:
        body = significant + "0" * (point - k)
    elif 0 < point <= 21:
        body = significant[:point] + "." + significant[point:]
    elif -6 < point <= 0:
        body = "0." + "0" * (-point) + significant
    else:
        e = point - 1
        body = significant[0] + ("." + significant[1:] if k > 1 else "") + "e" + ("+" if e >= 0 else "-") + str(abs(e))
    return sign + body


def canonical_json(value: Any) -> str:
    """The exact text a report signature covers.

    Object keys sorted by UTF-16 code unit, no whitespace, strings and numbers as JavaScript's
    ``JSON.stringify`` writes them. The same rule as the server; shared test vectors hold the server, the
    TypeScript SDK and this function to identical bytes.
    """
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, str):
        return _quote(value)
    if isinstance(value, (int, float)):
        return _number(value)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, dict):
        if not all(isinstance(k, str) for k in value):
            raise ValueError("canonical_json: object keys must be text")
        return "{" + ",".join(f"{_quote(k)}:{canonical_json(value[k])}" for k in sorted(value, key=_utf16_order)) + "}"
    raise ValueError(f"canonical_json: unsupported {type(value).__name__}")


# ---- Ed25519, verification only (RFC 8032, section 5.1.7) --------------------------------------------

_P = 2**255 - 19
_L = 2**252 + 27742317777372353535851937790883648493
_D = -121665 * pow(121666, _P - 2, _P) % _P
_SQRT_M1 = pow(2, (_P - 1) // 4, _P)
_Point = Tuple[int, int, int, int]  # extended coordinates (X, Y, Z, T) with x = X/Z, y = Y/Z, xy = T/Z


def _recover_x(y: int, sign: int) -> Optional[int]:
    if y >= _P:
        return None
    x2 = (y * y - 1) * pow(_D * y * y + 1, _P - 2, _P) % _P
    if x2 == 0:
        return None if sign else 0
    x = pow(x2, (_P + 3) // 8, _P)
    if (x * x - x2) % _P != 0:
        x = x * _SQRT_M1 % _P
    if (x * x - x2) % _P != 0:
        return None
    return _P - x if (x & 1) != sign else x


def _decode(encoded: bytes) -> Optional[_Point]:
    y = int.from_bytes(encoded, "little")
    sign = y >> 255
    y &= (1 << 255) - 1
    x = _recover_x(y, sign)
    return None if x is None else (x, y, 1, x * y % _P)


def _encode(point: _Point) -> bytes:
    z_inverse = pow(point[2], _P - 2, _P)
    x, y = point[0] * z_inverse % _P, point[1] * z_inverse % _P
    return (y | ((x & 1) << 255)).to_bytes(32, "little")


def _add(p: _Point, q: _Point) -> _Point:
    a = (p[1] - p[0]) * (q[1] - q[0]) % _P
    b = (p[1] + p[0]) * (q[1] + q[0]) % _P
    c = 2 * p[3] * q[3] * _D % _P
    d = 2 * p[2] * q[2] % _P
    e, f, g, h = b - a, d - c, d + c, b + a
    return (e * f % _P, g * h % _P, f * g % _P, e * h % _P)


def _multiply(scalar: int, point: _Point) -> _Point:
    result: _Point = (0, 1, 1, 0)
    while scalar > 0:
        if scalar & 1:
            result = _add(result, point)
        point = _add(point, point)
        scalar >>= 1
    return result


_BASE_Y = 4 * pow(5, _P - 2, _P) % _P
_BASE_X = _recover_x(_BASE_Y, 0)
assert _BASE_X is not None
_BASE: _Point = (_BASE_X, _BASE_Y, 1, _BASE_X * _BASE_Y % _P)


def ed25519_verify(public_key: bytes, message: bytes, signature: bytes) -> bool:
    """True when ``signature`` is a valid Ed25519 signature of ``message`` under ``public_key``.

    Verification only; there is no signing here. A signature whose scalar is not below the group order, or
    whose points are not in canonical form, is refused. The check is ``[S]B - [k]A == R`` compared as
    encoded bytes, as OpenSSL does it.
    """
    if len(public_key) != 32 or len(signature) != 64:
        return False
    a = _decode(public_key)
    if a is None:
        return False
    r_bytes = signature[:32]
    s = int.from_bytes(signature[32:], "little")
    if s >= _L:
        return False
    k = int.from_bytes(hashlib.sha512(r_bytes + public_key + message).digest(), "little") % _L
    minus_a: _Point = (-a[0] % _P, a[1], 1, -a[3] % _P)
    return _encode(_add(_multiply(s, _BASE), _multiply(k, minus_a))) == r_bytes


# ---- Report verification -----------------------------------------------------------------------------


@dataclass(frozen=True)
class ReportVerification:
    """The answer of :func:`verify_assessment_report`. ``reason`` is one of :data:`VERIFICATION_REASONS`."""

    valid: bool
    reason: str
    report_id: Optional[str]
    key_id: Optional[str]
    #: ``retired`` when the key list says so. A retired key still verifies what it signed.
    key_status: Optional[str]
    meaning: str = SIGNATURE_MEANING


def _decode_base64(text: Any, length: int) -> Optional[bytes]:
    if not isinstance(text, str) or not re.fullmatch(r"[A-Za-z0-9+/]*={0,2}", text) or len(text) % 4:
        return None
    try:
        raw = base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        return None
    return raw if len(raw) == length else None


def _find_key(keys: Any, key_id: str) -> Optional[Tuple[Any, Optional[str]]]:
    if isinstance(keys, Mapping) and isinstance(keys.get("keys"), (list, tuple)):
        keys = keys["keys"]  # the answer of fetch_registry_keys
    if isinstance(keys, (list, tuple)):
        for k in keys:
            if isinstance(k, Mapping) and k.get("keyId") == key_id:
                return k.get("publicKey"), "retired" if k.get("status") == "retired" else "active"
        return None
    if isinstance(keys, Mapping) and key_id in keys:
        return keys[key_id], None
    return None


def verify_assessment_report(envelope: Any, public_keys: PublicKeys) -> ReportVerification:
    """Verify a report envelope offline against public keys you supply.

    ``public_keys`` maps key id to the base64 public key, or is a list of ``{"keyId", "publicKey"}``, or the
    answer of :func:`fetch_registry_keys`. Pass keys you obtained and stored yourself: verifying a report with
    keys fetched in the same breath from the same server only shows that the server agrees with itself.

    Never raises for a report that does not verify; read ``valid`` and ``reason``. This says nothing about
    whether the report is still current: ask the registry (:func:`fetch_assessment_report`).
    """
    report = envelope.get("report") if isinstance(envelope, Mapping) else None
    signature = envelope.get("signature") if isinstance(envelope, Mapping) else None
    report_id = report.get("reportId") if isinstance(report, Mapping) else None
    report_id = report_id if isinstance(report_id, str) and report_id else None
    key_id = signature.get("keyId") if isinstance(signature, Mapping) else None
    key_id = key_id if isinstance(key_id, str) else None

    def result(reason: str, key_status: Optional[str] = None) -> ReportVerification:
        return ReportVerification(reason == "ok", reason, report_id, key_id, key_status)

    if not isinstance(report, Mapping) or not isinstance(signature, Mapping) or key_id is None or report_id is None:
        return result("malformed")
    if signature.get("alg") != "Ed25519":
        return result("unsupported_algorithm")
    # The key named beside the signature must be the one the signed body names.
    if report.get("keyId") != key_id:
        return result("key_mismatch")
    found = _find_key(public_keys, key_id)
    if found is None:
        return result("unknown_key")
    public_key = _decode_base64(found[0], 32)
    sig = _decode_base64(signature.get("value"), 64)
    if public_key is None or sig is None:
        return result("malformed", found[1])
    try:
        message = canonical_json(dict(report)).encode("utf-8")
    except (ValueError, RecursionError):
        return result("malformed", found[1])
    return result("ok" if ed25519_verify(public_key, message, sig) else "bad_signature", found[1])


# ---- Artifact hashes ---------------------------------------------------------------------------------


def sha256_hex(source: Union[str, os.PathLike[str], bytes, bytearray, memoryview]) -> str:
    """SHA-256 of a file (by path, read in chunks) or of bytes, as lower-case hex."""
    digest = hashlib.sha256()
    if isinstance(source, (bytes, bytearray, memoryview)):
        digest.update(source)
        return digest.hexdigest()
    with open(os.fspath(source), "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_artifact_hash(
    source: Union[str, os.PathLike[str], bytes, bytearray, memoryview], expected_sha256: str
) -> bool:
    """Whether a file or bytes have the SHA-256 a report lists for them. The file never leaves this machine.

    ``expected_sha256`` is 64 hexadecimal characters in either case; anything else raises ``ValueError``.
    """
    if not isinstance(expected_sha256, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha256):
        raise ValueError("expected_sha256 must be 64 hexadecimal characters")
    return sha256_hex(source) == expected_sha256.lower()


# ---- Fetching ----------------------------------------------------------------------------------------

_REPORT_ID = re.compile(r"ar_[a-z0-9]{8,40}")


def _request(
    method: str, path: str, body: Optional[Dict[str, Any]], base_url: Optional[str], timeout: float
) -> Dict[str, Any]:
    given = base_url if base_url is not None else (os.environ.get("AA_BASE_URL") or DEFAULT_BASE_URL)
    base = _api_base(given, False)
    if not isinstance(timeout, (int, float)) or isinstance(timeout, bool) or not timeout > 0:
        raise AccreditedError("timeout must be a positive number of seconds.", "CONFIG", 0)
    headers = {"Accept": "application/json", "User-Agent": f"accredited-agentic-sdk-python/{VERSION}"}
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    # A redirect could lead to a server that is not the registry. Never follow one. No key is ever sent.
    opener = urllib.request.build_opener(_NoRedirect())
    request = urllib.request.Request(base + path, data=data, method=method, headers=headers)
    try:
        with opener.open(request, timeout=timeout) as response:
            status, raw = response.status, _read_body(response)
    except urllib.error.HTTPError as e:
        status = e.code
        try:
            raw = _read_body(e.fp) if e.fp is not None else None
        except (OSError, http.client.HTTPException):
            raw = None  # the status line arrived; a cut-off error body changes nothing
        finally:
            e.close()
    except urllib.error.URLError as e:
        if isinstance(e.reason, (socket.timeout, TimeoutError)):
            raise AccreditedError(f"No answer within {timeout} s.", "TIMEOUT", 0) from None
        raise AccreditedError(f"Could not reach the registry ({type(e.reason).__name__}).", "NETWORK", 0) from None
    except (socket.timeout, TimeoutError):
        raise AccreditedError(f"No answer within {timeout} s.", "TIMEOUT", 0) from None
    except (OSError, http.client.HTTPException) as e:
        raise AccreditedError(f"Could not reach the registry ({type(e).__name__}).", "NETWORK", 0) from None
    if 300 <= status < 400:
        raise AccreditedError(
            "The server answered with a redirect, which is not followed. Check base_url.", "REDIRECT", status
        )
    parsed: Any = None
    if raw is not None:
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (ValueError, RecursionError):
            parsed = None
    if status >= 400:
        error = parsed.get("error") if isinstance(parsed, dict) else None
        error = error if isinstance(error, dict) else {}
        message, code = error.get("message"), error.get("code")
        raise AccreditedError(
            message[:500] if isinstance(message, str) and message else f"HTTP {status}",
            code if isinstance(code, str) and code else "HTTP_ERROR",
            status,
        )
    if not isinstance(parsed, dict):
        raise AccreditedError(f"The server answered {status} without a readable JSON body.", "INVALID_RESPONSE", status)
    return parsed


def _text(value: Any) -> bool:
    return isinstance(value, str) and bool(value)


def fetch_assessment_report(report_id: str, *, base_url: Optional[str] = None, timeout: float = 10.0) -> Dict[str, Any]:
    """Fetch a report envelope and its current status: ``{"report", "signature", "status"}``.

    Fetching proves nothing by itself: pass the result to :func:`verify_assessment_report` with keys you
    already trust, and read ``status["state"]`` (``current``, ``superseded`` or ``revoked``).
    """
    if not isinstance(report_id, str) or not _REPORT_ID.fullmatch(report_id):
        raise AccreditedError("That is not an assessment report id.", "INVALID_ID", 0)
    body = _request("GET", f"/registry/reports/{report_id}", None, base_url, timeout)
    report, signature, status = body.get("report"), body.get("signature"), body.get("status")
    if (
        not isinstance(report, dict)
        or not isinstance(signature, dict)
        or not _text(signature.get("keyId"))
        or not _text(signature.get("value"))
        or not isinstance(status, dict)
        or status.get("state") not in ("current", "superseded", "revoked")
    ):
        raise AccreditedError("The server's answer is not an assessment report.", "INVALID_RESPONSE", 200)
    # A different report than the one asked for is not an answer to the question.
    if report.get("reportId") != report_id:
        raise AccreditedError("The server returned a different report.", "INVALID_RESPONSE", 200)
    return {"report": report, "signature": signature, "status": status}


def fetch_registry_keys(*, base_url: Optional[str] = None, timeout: float = 10.0) -> Dict[str, Any]:
    """Fetch the registry's published signing keys: ``{"keys": [{"keyId", "publicKey", "status"}, ...]}``.

    Store them. A key you fetched earlier, or obtained through another channel, is what makes later
    verification independent of the server that hands out reports.
    """
    body = _request("GET", "/registry/keys", None, base_url, timeout)
    keys = body.get("keys")
    if not isinstance(keys, list) or not all(
        isinstance(k, dict) and _text(k.get("keyId")) and _text(k.get("publicKey")) for k in keys
    ):
        raise AccreditedError("The server's answer is not a key list.", "INVALID_RESPONSE", 200)
    return body


def verify_assessment_report_online(
    envelope: Mapping[str, Any], *, base_url: Optional[str] = None, timeout: float = 10.0
) -> Dict[str, Any]:
    """Ask the registry to check an envelope: signature, key, whether it was issued there, and its status now.

    This trusts the server's answer. It complements :func:`verify_assessment_report`, which trusts only the
    keys you hold: the offline check cannot know that a report was superseded or its approval revoked.
    """
    payload: List[Tuple[str, Any]] = [("report", envelope.get("report")), ("signature", envelope.get("signature"))]
    body = _request("POST", "/registry/reports/verify", {"envelope": dict(payload)}, base_url, timeout)
    if not isinstance(body.get("valid"), bool) or not isinstance(body.get("signatureValid"), bool):
        raise AccreditedError("The server's answer is not a verification result.", "INVALID_RESPONSE", 200)
    return body
