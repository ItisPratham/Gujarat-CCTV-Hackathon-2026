"""Password and bearer-token primitives for the Phase 1 demo auth layer.

Uses only Python's standard library: scrypt for passwords, random opaque
session tokens, SHA-256 for stored token digests, and constant-time compares.
Also holds file_inside, the containment check for serving stored files, and
require_stream_url, the scheme check for a camera URL before it is opened.
"""

import base64
import hashlib
import hmac
import os
import re
import secrets
from pathlib import Path

_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32


def normalise_email(email: str) -> str:
    return email.strip().lower()


def file_inside(root: str, relative: str) -> Path | None:
    """The file at root/relative, or None unless it is an existing file
    that really lies under root. `relative` is a stored, worker-reported
    path: an absolute value, `..` segments or a symlink out of root must
    never be served, so both sides are resolved before comparing."""
    base = Path(root).resolve()
    path = (base / relative).resolve()
    return path if path.is_relative_to(base) and path.is_file() else None


_STREAM_URL = re.compile(r"(?:https?|rtsps?)://\S", re.IGNORECASE)


def require_stream_url(url: str | None) -> str:
    """`url`, or ValueError unless it is an http, https, rtsp or rtsps URL.

    Call it wherever a stored camera URL is handed to ffmpeg, ffprobe or an
    OpenCV worker: those open a bare path, file:, concat: or data: as readily
    as a network stream. The host is deliberately not checked, since local
    MediaMTX relays are loopback. The message never repeats the URL, which
    may carry credentials."""
    if not url or not _STREAM_URL.match(url):
        raise ValueError("Camera stream URL must start with http://, https://, rtsp:// or rtsps://")
    return url


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P, dklen=_SCRYPT_DKLEN
    )
    return "scrypt${}${}${}${}${}".format(
        _SCRYPT_N,
        _SCRYPT_R,
        _SCRYPT_P,
        base64.urlsafe_b64encode(salt).decode("ascii"),
        base64.urlsafe_b64encode(derived).decode("ascii"),
    )


def verify_password(password: str, encoded: str) -> bool:
    try:
        scheme, n, r, p, salt_b64, digest_b64 = encoded.split("$", 5)
        if scheme != "scrypt":
            return False
        salt = base64.urlsafe_b64decode(salt_b64.encode("ascii"))
        expected = base64.urlsafe_b64decode(digest_b64.encode("ascii"))
        actual = hashlib.scrypt(
            password.encode("utf-8"), salt=salt, n=int(n), r=int(r), p=int(p), dklen=len(expected)
        )
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


def new_session_token() -> str:
    return secrets.token_urlsafe(32)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()
