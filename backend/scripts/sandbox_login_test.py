#!/usr/bin/env python3
"""Fast offline checks of the sandbox sign-in (`sandbox_login`).

Run from the repository root:
    backend/.venv/bin/python backend/scripts/sandbox_login_test.py

No database, sandbox, or running backend is required: `httpx.MockTransport`
stands in for the sandbox, and every host and credential here is synthetic.
The sandbox answers a rejected sign-in with HTTP 200 and the sign-in page
again, so this pins down what is posted and that such an answer is raised
instead of being taken for a session.
"""

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException  # noqa: E402

from app.pipeline.catalogue import sandbox_login  # noqa: E402
from app.routers import hls_proxy  # noqa: E402

BASE = "https://sandbox.example.invalid"
EMAIL = "officer@example.invalid"
PASSWORD = "synthetic-sign-in-secret"

# The form as the live sign-in page serves it (action, method and field
# names read with one anonymous GET on 2026-10-07; the rest is filler).
SIGN_IN_PAGE = (
    '<html><body><form method="POST" action="/auth/login">'
    '<input type="email" name="email"><input name="password">'
    '<button type="submit">Sign in</button></form></body></html>'
)
# What an accepted sign-in lands on is not known (none has been run with the
# email yet). The sign-out form is here because it is the nearest thing to
# the sign-in form that such a page could plausibly carry.
GRID_PAGE = (
    "<html><body><h1>Camera grid</h1>"
    '<form method="POST" action="/auth/logout"><button>Sign out</button></form></body></html>'
)


def settings(password: str | None = PASSWORD, email: str | None = None) -> SimpleNamespace:
    return SimpleNamespace(
        sandbox_browser_base_url=BASE, sandbox_access_password=password, sandbox_access_email=email
    )


def accepted_with_redirect(request: httpx.Request) -> httpx.Response:
    if request.method == "POST":
        return httpx.Response(303, headers={"location": "/", "set-cookie": "session=synthetic; Path=/"})
    return httpx.Response(200, html=GRID_PAGE)


def accepted_with_json(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"ok": True})


def rejected_with_page(request: httpx.Request) -> httpx.Response:
    # Sets a cookie as well: a CDN may do that on any response, which is why
    # "a cookie arrived" is not what sandbox_login goes by.
    return httpx.Response(200, html=SIGN_IN_PAGE, headers={"set-cookie": "edge=1; Path=/"})


def rejected_with_other_markup(request: httpx.Request) -> httpx.Response:
    # Same form, spelled the other ways a server may write it.
    return httpx.Response(200, html="<FORM class='card'\n ACTION = '&#x2F;auth&#x2F;login' method=post></FORM>")


def rejected_with_redirect(request: httpx.Request) -> httpx.Response:
    if request.method == "POST":
        return httpx.Response(303, headers={"location": "/auth/login"})
    return httpx.Response(200, html=SIGN_IN_PAGE)


def rejected_with_401(request: httpx.Request) -> httpx.Response:
    return httpx.Response(401, text="Unauthorized")


async def sign_in(config: SimpleNamespace, sandbox, follow_redirects: bool = True) -> list[httpx.Request]:
    """Run sandbox_login against the stand-in; return the requests it made."""
    seen: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return sandbox(request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(record), follow_redirects=follow_redirects) as client:
        await sandbox_login(client, config)
    return seen


async def checks() -> None:
    # No password configured: no request at all, with or without an email.
    assert await sign_in(settings(password=None), rejected_with_page) == []
    assert await sign_in(settings(password="", email=EMAIL), rejected_with_page) == []

    # Password only (the default, and what a blank SANDBOX_ACCESS_EMAIL= gives).
    for no_email in (None, ""):
        post = (await sign_in(settings(email=no_email), accepted_with_redirect))[0]
        assert (post.method, post.url.path) == ("POST", "/auth/login")
        assert post.headers["content-type"] == "application/x-www-form-urlencoded"
        assert parse_qs(post.content.decode()) == {"password": [PASSWORD]}, "an unset email must not be posted"

    # Email and password, under the form's own field names.
    post = (await sign_in(settings(email=EMAIL), accepted_with_redirect))[0]
    assert parse_qs(post.content.decode()) == {"email": [EMAIL], "password": [PASSWORD]}

    # Accepted, whichever way the sandbox says so.
    for accepted in (accepted_with_redirect, accepted_with_json):
        await sign_in(settings(email=EMAIL), accepted)

    # On a client that does not follow redirects, the redirect itself is the
    # answer: accepted unless it points back at the sign-in page.
    await sign_in(settings(email=EMAIL), accepted_with_redirect, follow_redirects=False)
    try:
        await sign_in(settings(email=EMAIL), rejected_with_redirect, follow_redirects=False)
    except httpx.HTTPError:
        pass
    else:
        raise AssertionError("an unfollowed redirect back to the sign-in page was taken for an accepted sign-in")

    # Rejected: the sign-in page again (directly or after a redirect), or a 4xx.
    rejection = None
    for config in (settings(), settings(email=EMAIL)):
        for rejected in (rejected_with_page, rejected_with_other_markup, rejected_with_redirect, rejected_with_401):
            try:
                await sign_in(config, rejected)
            except httpx.HTTPError as exc:
                rejection = exc
            else:
                raise AssertionError(f"{rejected.__name__} was taken for an accepted sign-in")
            message = str(rejection)
            assert "sign-in was rejected" in message
            assert "SANDBOX_ACCESS_EMAIL" in message and "SANDBOX_ACCESS_PASSWORD" in message
            for leak in (BASE, "example.invalid", "http", "/auth/login", EMAIL, PASSWORD):
                assert leak not in message, f"the message must not carry {leak!r}"

    # HLS proxy: a failed sign-in is a 502 that says so, and the client that
    # failed is closed and not kept for the next request.
    made: list[httpx.AsyncClient] = []

    async def failing_sign_in(client: httpx.AsyncClient, _settings) -> None:
        made.append(client)
        raise rejection

    hls_proxy.sandbox_login = failing_sign_in
    hls_proxy.get_settings = settings
    for _ in range(2):
        try:
            await hls_proxy._upstream_client()
        except HTTPException as exc:
            assert exc.status_code == 502
            assert "sign-in" in exc.detail and "session expired" not in exc.detail
            assert BASE not in exc.detail and PASSWORD not in exc.detail
        else:
            raise AssertionError("a rejected sign-in must not hand back a client")
    assert hls_proxy._client is None
    assert len(made) == 2 and made[0] is not made[1], "the second request must sign in afresh"
    assert all(client.is_closed for client in made)

    # One upstream session for every viewer: the gateway allows one per IP,
    # so a second sign-in would evict the first viewer's stream.
    signed: list[httpx.AsyncClient] = []

    async def counting_sign_in(client: httpx.AsyncClient, _settings) -> None:
        signed.append(client)

    hls_proxy.sandbox_login = counting_sign_in
    first = await hls_proxy._upstream_client()
    assert await hls_proxy._upstream_client() is first and len(signed) == 1
    await hls_proxy._forget_session(first)
    assert hls_proxy._client is first and not first.is_closed, "a session just signed in is not dropped again"
    hls_proxy._signed_in_at -= hls_proxy._RESIGN_INTERVAL + 1
    await hls_proxy._forget_session(first)
    assert hls_proxy._client is None
    assert not first.is_closed, "requests still in flight on the refused session must be left to finish"
    second = await hls_proxy._upstream_client()
    assert second is not first and len(signed) == 2, "a refused session is replaced by one fresh sign-in"
    await first.aclose()
    await second.aclose()
    hls_proxy._client = None


def main() -> int:
    asyncio.run(checks())
    print("PASS: sandbox sign-in posts the configured fields and a rejected sign-in is raised, not cached")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
