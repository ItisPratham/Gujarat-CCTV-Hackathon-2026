"""Shared plumbing for the live-backend test scripts in this directory.

Import it as `from _harness import ...`; the scripts put this directory on
sys.path first so it works both when run directly and when imported.
"""

import re

# One list for every check run in the process; (name, ok, detail) tuples.
# ok is None for a check that could not run for a reason that isn't a defect
# (an upstream outage) -- reported as SKIP, never as a failure.
RESULTS = []


def pg_dsn(sqlalchemy_url: str) -> str:
    """postgresql+psycopg2://... -> postgresql://... (psycopg2.connect wants
    a plain DSN, not a SQLAlchemy dialect URL)."""
    return re.sub(r"^postgresql\+\w+://", "postgresql://", sqlalchemy_url)


def require(response, expected, label: str):
    """Assert the status code (an int, or a list/tuple of acceptable codes)
    and return the decoded JSON body, or None for an empty body."""
    codes = expected if isinstance(expected, (list, tuple)) else (expected,)
    if response.status_code not in codes:
        raise AssertionError(f"{label}: expected {expected}, got {response.status_code}: {response.text[:300]}")
    return response.json() if response.content else None


def check(name):
    """Decorator: run a test, catch anything, record (name, ok, detail).
    Forwards arbitrary args/kwargs so checks can take more than just `ctx`."""
    def wrap(fn):
        def runner(*args, **kwargs):
            try:
                ok, detail = fn(*args, **kwargs)
            except Exception as exc:  # noqa: BLE001 - a test crashing is a failure, not a crash
                ok, detail = False, f"raised {type(exc).__name__}: {exc}"
            RESULTS.append((name, ok, detail))
            status = "SKIP" if ok is None else ("PASS" if ok else "FAIL")
            print(f"  [{status}] {name} - {detail}")
            return ok
        runner.__name__ = fn.__name__
        return runner
    return wrap


def print_summary(results) -> int:
    """Print the PASS/FAIL/SKIPPED block; return the process exit code."""
    print(f"\n{'=' * 60}")
    passed = sum(1 for _, ok, _ in results if ok)
    skipped = [n for n, ok, _ in results if ok is None]
    failed = [n for n, ok, _ in results if ok is not None and not ok]
    print(f"{passed}/{len(results) - len(skipped)} passed" + (f" ({len(skipped)} skipped)" if skipped else ""))
    if skipped:
        print("SKIPPED: " + ", ".join(skipped))
    if failed:
        print("FAILED: " + ", ".join(failed))
    print(f"{'=' * 60}")
    return 0 if not failed else 1
