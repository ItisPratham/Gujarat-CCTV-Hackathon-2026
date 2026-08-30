# Sentinel analytics workers

This directory contains the heavy, separate Python environment for the live
analytics workers. It is intentionally separate from `backend/.venv`: the
backend starts a worker as a subprocess and receives observations or aggregate
counts over HTTP.

Use the backend's analytics endpoints for normal operation. They supply the
worker with the locally configured catalogue settings and keep its lifecycle,
logs, and concurrency limit visible to the operator console.

## Prerequisites

- The backend is running and its database migrations have been applied.
- The authorised sandbox catalogue URL is configured in `backend/.env`, and
  the desired camera has been synchronised into the registry.
- `WORKER_API_TOKEN` is configured in `backend/.env`; the backend passes it
  to subprocesses as `SENTINEL_WORKER_API_TOKEN` so ingestion cannot reuse a
  human browser session.
- Python 3.13 and `ffmpeg` are available on `PATH`.

Do not put catalogue URLs, stream URLs, tokens, or observed identifiers in
this README, commands copied into Git, or worker logs.

## macOS / Apple Silicon setup

Create the worker environment from the repository root:

```zsh
cd multi-object-tracking
python3.13 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install torch torchvision ultralytics opencv-python numpy fast-alpr onnxruntime
```

The checked-in `requirements.txt` includes CUDA packages for NVIDIA/Windows
development. Do not install it unchanged on macOS. PyTorch automatically uses
Apple Metal (`mps`) when it is available; `onnxruntime` is the portable OCR
runtime for this setup.

Verify the environment:

```zsh
python -c "import torch; print(torch.__version__); print('MPS available:', torch.backends.mps.is_available())"
```

The first worker start can download the YOLO model weights, so it may take
longer than later starts.

## Start and monitor one ANPR worker

Use a camera ID already present in the registry. Start with one worker: every
worker opens its own copy of the live stream, and the backend enforces the
configured concurrency limit.

Start/stop it from the authenticated Live view, or call the same analytics
endpoints with an authenticated session cookie. Then monitor the redacted
worker log locally:

```zsh
tail -f worker_logs/camera-YOUR_CAMERA_ID-vehicle.log
```

The vehicle worker performs detection, tracking, and corroborated plate
reading. It reports only confirmed plates to `POST /api/sightings`; a matching
active watchlist entry can then create an alert.

Stop the worker when it is no longer needed:

Use the Live view's stop control when it is no longer needed.

## Person-counting worker

The optional person mode records periodic aggregate counts. It does not
identify people, create sightings, match watchlists, or create alerts.

Select Person mode in the authenticated Live view. The same role boundary
applies: a viewer may inspect status and detector output, while an operator
grant is required to start or stop the worker.

## Common failures

- **Worker not found:** create this directory's `.venv`; the backend resolves
  the worker interpreter from `multi-object-tracking/.venv`.
- **Catalogue unavailable:** confirm the authorised `SANDBOX_CATALOGUE_URL`
  in `backend/.env`, restart the backend, and re-run the registry sync.
- **`MPS available: False`:** the worker will run on CPU and may not keep up
  with a live feed. Do not compensate by opening multiple workers.
- **No sightings or alerts:** the worker may be healthy but have no confirmed
  readable plate yet. Check its log and telemetry before treating this as a
  failure.

For the event semantics, timestamp anchoring, and known limitations, see
[`docs/model2-build-spec.md`](../docs/model2-build-spec.md).
