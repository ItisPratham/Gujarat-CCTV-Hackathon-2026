#!/usr/bin/env python3
"""
Two named catalogue sources, each read by a different adapter, land in the
one registry and come back from the camera list the Live view reads.

A stub HTTP server on 127.0.0.1 serves the two synthetic fixtures in
backend/fixtures/ (catalogue_sentinel_default.json, catalogue_gov_feed.json).
The script registers one source per adapter, syncs both through the API and
reads GET /api/cameras. It also checks that a failing source sync is audited
with the error class only. Nothing outside this machine is contacted.

What this shows: two catalogue-format adapters feeding one registry and one
camera list, with provenance (source_id) kept per camera. What it does not
show: any media. No stream is opened, the fixture hosts are reserved example
names, and stream transport is still RTSP/HLS only -- this is not two vendor
VMS stream connectors.

Usage (from backend/, backend running on port 8000):
    .venv/bin/python scripts/catalogue_two_sources_test.py
    .venv/bin/python scripts/catalogue_two_sources_test.py --base-url http://127.0.0.1:8000

Sources and cameras it creates are removed afterwards. Audit events are
append-only and stay.
"""

import argparse
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from _harness import RESULTS, check, print_summary, require  # noqa: E402
from smoke_test import Ctx  # noqa: E402

MARKER = "TWOSOURCETEST"
FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
# Reserved example host (RFC 2606): never resolved or fetched by this test.
BROWSER_BASE = "https://viewer.example"
ADAPTER_FIXTURES = {"sentinel_default": "catalogue_sentinel_default.json", "gov_feed": "catalogue_gov_feed.json"}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        fixture = FIXTURES / self.path.lstrip("/")
        found = fixture.name in ADAPTER_FIXTURES.values()
        body = fixture.read_bytes() if found else b"<html>not a catalogue</html>"
        self.send_response(200)
        self.send_header("Content-Type", "application/json" if found else "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def register(ctx, stub, adapter, path):
    return require(
        ctx.client.post("/api/catalogue-sources", json={
            "name": f"{MARKER} {adapter} {path}", "adapter": adapter, "allow_private_host": True,
            "base_url": f"http://127.0.0.1:{stub.server_port}/{path}", "browser_base_url": BROWSER_BASE,
        }),
        201, f"register {adapter} source",
    )["id"]


@check("two sources, two adapters -> one registry, one camera list")
def test_two_sources(ctx, stub):
    ids = {adapter: register(ctx, stub, adapter, path) for adapter, path in ADAPTER_FIXTURES.items()}
    for adapter, source_id in ids.items():
        result = require(ctx.client.post(f"/api/catalogue-sources/{source_id}/sync"), 200, f"sync {adapter}")
        if (result["fetched"], result["inserted"]) != (2, 2):
            return False, f"{adapter} sync: {result}"

    listed = {c["camera_id"]: c for c in require(ctx.client.get("/api/cameras"), 200, "camera list")}
    a, b = ids["sentinel_default"], ids["gov_feed"]
    expected = {f"src{a}-101": a, f"src{a}-102": a, f"src{b}-cam01": b, f"src{b}-cam02": b}
    missing = [cid for cid, source_id in expected.items() if listed.get(cid, {}).get("source_id") != source_id]
    if a == b or missing:
        return False, f"not listed with its own source_id: {missing}"

    # Each adapter read its own format. The list keeps source URLs
    # server-side, so those are read from the registry: the first format
    # carries its media URLs and a relative HLS path, the second carries
    # none and gets an HLS URL built on browser_base_url and no RTSP or WHEP.
    urls = {
        row[0]: row[1:]
        for row in ctx.sql(
            "SELECT camera_id, rtsp_url, webrtc_url, hls_url FROM cameras WHERE source_id IN (%s, %s)", (a, b)
        )
    }
    alpha, beta, beta_plain = listed[f"src{a}-101"], listed[f"src{b}-cam02"], listed[f"src{b}-cam01"]
    ok = (
        alpha["name"] == "SYNTHETIC Alpha Gate"
        and (alpha["codec"], alpha["width"], alpha["stream_available"]) == ("h264", 1920, True)
        and urls[f"src{a}-101"] == (
            "rtsp://source-a.example:8554/synthetic/101",
            "http://source-a.example:8889/synthetic/101/whep",
            f"{BROWSER_BASE}/synthetic/101/index.m3u8",
        )
        and beta["name"] == "SYNTHETIC Beta Depot"
        and (beta["codec"], beta["width"], beta["camera_number"], beta["stream_available"]) == ("h265", 1280, 2, True)
        and urls[f"src{b}-cam02"] == ("", "", f"{BROWSER_BASE}/cam02/index.m3u8")
        and beta_plain["codec"] is None
    )
    return ok, f"4 cameras listed under source ids {a} and {b}, fields as each format gives them"


@check("gov_feed source without browser_base_url -> 422")
def test_gov_feed_needs_browser_base(ctx, stub):
    r = ctx.client.post("/api/catalogue-sources", json={
        "name": f"{MARKER} no base", "adapter": "gov_feed", "allow_private_host": True,
        "base_url": f"http://127.0.0.1:{stub.server_port}/catalogue_gov_feed.json",
    })
    return r.status_code == 422, f"HTTP {r.status_code}"


@check("failed source sync -> 502 and a failure audit event with the error class only")
def test_failed_sync_audited(ctx, stub):
    source_id = register(ctx, stub, "sentinel_default", "missing.json")
    name = f"{MARKER} sentinel_default missing.json"
    r = ctx.client.post(f"/api/catalogue-sources/{source_id}/sync")
    events = [
        e for e in ctx.current_run_audit_events()
        if e["action"] == "catalogue_source.synced" and e["target_id"] == name
    ]
    ok = (
        r.status_code == 502
        and len(events) == 1
        and events[0]["result"] == "failure"
        and events[0]["details"] == {"error": "DecodingError"}
    )
    return ok, f"HTTP {r.status_code}; audit {[(e['result'], e['details']) for e in events]}"


def cleanup(ctx):
    like = (f"{MARKER}%",)
    ctx.sql("DELETE FROM cameras WHERE source_id IN (SELECT id FROM catalogue_sources WHERE name LIKE %s)", like)
    ctx.sql("DELETE FROM catalogue_sources WHERE name LIKE %s", like)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    ctx = Ctx(parser.parse_args().base_url)
    stub = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=stub.serve_forever, daemon=True).start()
    try:
        cleanup(ctx)  # a previous run that died before its own cleanup
        test_two_sources(ctx, stub)
        test_gov_feed_needs_browser_base(ctx, stub)
        test_failed_sync_audited(ctx, stub)
    finally:
        stub.shutdown()
        cleanup(ctx)
        ctx.close()
    return print_summary(RESULTS)


if __name__ == "__main__":
    sys.exit(main())
