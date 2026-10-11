"""
Bake the footage and detections for the cooperative-ANPR proof of concept
=========================================================================
The client's /live/wow page replays a staged journey: one vehicle passing
seven cameras, each camera alerting only its neighbours. That page does no
inference. This script produces everything it plays, offline, from locally
recorded clips:

  1. cuts each stop's window out of its source clip, re-encoded at a constant
     30 fps so frame N is at exactly N/30 s in the browser;
  2. runs this folder's own detector (YOLO) and plate reader (plates.py) over
     every frame of that cut;
  3. finds the watched vehicle by its plate, then follows it through the cut
     by nearest-box association outward from the best plate read;
  4. writes the cut, a poster, the plate crop and one show.json holding the
     per-frame boxes and every plate read.

Why not the live worker's tracker: on these handheld pans it fragments or
loses the vehicle (one clip produced no usable track at all), while the
detector itself finds it in every frame. With a single known target, plain
association from a plate-confirmed anchor is the simpler and steadier tool.

The lock-on moment is the third plate read, at the reader's normal gates,
that is within one character of the watched plate. The tolerance is the point
of a hand-off: a camera that has been told which plate to expect is matching
against it, not reading blind. The read actually made is stored and shown.

Outputs land in client/public/wow/, which is git-ignored: the footage shows
bystanders and the data carries a real registration number.

Usage (from multi-object-tracking/, with its venv):
    python wow_bake.py --plate GJ00XX0000
    python wow_bake.py --plate GJ00XX0000 --clips ../recorded-streams/newly_purpose_extra
"""

import argparse
import json
import math
import shutil
import subprocess
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np
from ultralytics import YOLO

import plates as plates_mod
import tracking_common as tc

FPS = 30
_HERE = Path(__file__).resolve().parent

# The journey, in order. `start`/`end` are seconds in the source clip, chosen
# by eye from per-frame analysis: each window opens with the vehicle already
# in view but small, and closes as it rides away. `lock_after` (seconds into
# the cut) skips an earlier, badly framed cluster of reads where there is one.
STOPS = [
    {"source": "1U_good", "start": 5.0, "end": 15.0},
    {"source": "2U_good", "start": 7.5, "end": 14.3, "lock_after": 3.4},
    {"source": "3_not_clear_1way", "start": 16.0, "end": 23.0},
    {"source": "4U_good", "start": 9.5, "end": 14.5},
    {"source": "5U_amc_okay", "start": 13.5, "end": 19.8},
    {"source": "6U_good", "start": 11.5, "end": 18.5},
    {"source": "7D_nand_verygood", "start": 5.0, "end": 13.0},
]

# Stills for neighbouring cameras that never see the vehicle: moments from the
# spare clips with ordinary traffic and the watched vehicle absent or distant.
# Only views that appear in none of the stops above -- each clip is a pan, so
# it shows two streets, and a neighbour that looked like a camera the audience
# has just watched would give the staging away.
DECOYS = [
    ("1D_good", 1.0),
    ("5D_good", 21.5),
    ("4U_extended_okay", 2.5),
    ("4U_extended_okay", 29.5),
    ("5D_good", 2.0),
]

VEHICLE_NAMES = ("car", "motorcycle", "bus", "truck")
# The reader's own gates for a two-row plate (plates.py): a read below either
# is recorded here but never counts towards a lock.
GATE_CONF = plates_mod.DEFAULT_MIN_CONF
GATE_WIDTH = plates_mod.DEFAULT_MIN_PLATE_WIDTH_TWO_ROW
MAX_GAP_FRAMES = 45
MAX_INTERPOLATE = 12
MAX_OTHERS = 12


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--plate", required=True, help="The watched vehicle's plate, e.g. GJ00XX0000")
    parser.add_argument("--clips", default=str(_HERE.parent / "recorded-streams" / "newly_purpose_extra"),
                        help="Folder holding the source clips")
    parser.add_argument("--out", default=str(_HERE.parent / "client" / "public" / "wow"),
                        help="Where the page's assets are written (git-ignored)")
    parser.add_argument("--model", default="yolo11x.pt", help="Detector checkpoint")
    parser.add_argument("--qa-dir", default=None, help="Also write a contact sheet per stop here, for eyeballing")
    parser.add_argument("--skip-encode", action="store_true", help="Reuse cuts already in --out")
    return parser.parse_args()


def lev(a, b):
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def area(b):
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def iou(a, b):
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    return inter / (area(a) + area(b) - inter + 1e-9)


def cut_clip(src, dst, start, end):
    """Re-encode [start, end) at constant 30 fps. -ss before -i with a
    re-encode is frame-accurate; a short GOP keeps browser seeks exact."""
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-ss", f"{start:.3f}", "-i", str(src), "-t", f"{end - start:.3f}",
         "-an", "-vf", f"fps={FPS}", "-c:v", "libx264", "-preset", "medium", "-crf", "20",
         "-pix_fmt", "yuv420p", "-g", "15", "-movflags", "+faststart", str(dst)],
        check=True,
    )


def grab_still(src, dst, at, width=960):
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-ss", f"{at:.3f}", "-i", str(src), "-frames:v", "1",
         "-vf", f"scale={width}:-2", "-q:v", "4", str(dst)],
        check=True,
    )


def detect(clip_path, model, reader, device, quantize, plate):
    """Every vehicle box in every frame, with a plate read on each motorcycle."""
    class_ids = {cid: name for cid, name in model.names.items() if name in VEHICLE_NAMES}
    cap = cv2.VideoCapture(str(clip_path))
    frames, width, height = [], 0, 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        height, width = frame.shape[:2]
        index = len(frames)
        result = model.predict(frame, conf=0.2, classes=list(class_ids), device=device,
                               quantize=quantize, imgsz=960, verbose=False)[0]
        row = []
        for k, (b, c, p) in enumerate(zip(result.boxes.xyxy.cpu().numpy(),
                                          result.boxes.cls.cpu().numpy().astype(int),
                                          result.boxes.conf.cpu().numpy())):
            det = {"box": [float(v) for v in b], "cls": class_ids[int(c)], "conf": float(p)}
            row.append(det)
            if det["cls"] != "motorcycle":
                continue
            x1, y1, x2, y2 = [int(v) for v in det["box"]]
            x1, y1 = max(0, x1), max(0, y1)
            if x2 - x1 < 2 or y2 - y1 < 2:
                continue
            # A throwaway id per box: the vote across frames is done below,
            # along the associated path, not by the reader's per-track state.
            uid = index * 1000 + k
            reader.read_crop(frame[y1:y2, x1:x2], uid, frame=frame, origin=(x1, y1),
                             frame_index=index, two_row_vehicle=True)
            seen = reader.seen.pop(uid, None)
            reader.votes.pop(uid, None)
            if seen is None:
                continue
            rx1, ry1, rx2, ry2 = seen["rel"]
            bw, bh = x2 - x1, y2 - y1
            pbox = [x1 + rx1 * bw, y1 + ry1 * bh, x1 + rx2 * bw, y1 + ry2 * bh]
            text = seen["text"]
            det["plate"] = {"box": pbox, "text": text, "conf": float(seen["conf"]),
                            "width": pbox[2] - pbox[0], "dist": lev(text, plate) if text else None}
        frames.append(row)
    cap.release()
    return frames, width, height


def is_gated_read(p, max_dist):
    return (p is not None and p["text"] and p["dist"] is not None and p["dist"] <= max_dist
            and p["conf"] >= GATE_CONF and p["width"] >= GATE_WIDTH)


def follow(frames, start_index, start_box, step):
    """Grow the path one frame at a time from a known box."""
    path, box, gap, f = {}, start_box, 0, start_index + step
    while 0 <= f < len(frames) and gap <= MAX_GAP_FRAMES:
        best = None
        diag = math.hypot(box[2] - box[0], box[3] - box[1]) + 1e-6
        for det in frames[f]:
            if det["cls"] != "motorcycle":
                continue
            overlap = iou(box, det["box"])
            dist = math.hypot((det["box"][0] + det["box"][2] - box[0] - box[2]) / 2,
                              (det["box"][1] + det["box"][3] - box[1] - box[3]) / 2) / diag
            ratio = area(det["box"]) / (area(box) + 1e-6)
            # Looser the longer the vehicle has been unseen: the phone pans,
            # so a lost box can reappear well away from where it was.
            lo, hi = 0.35 / (1 + 0.1 * gap), 2.8 * (1 + 0.1 * gap)
            if not (lo < ratio < hi) or not (overlap > 0.05 or dist < 0.8 + 0.15 * gap):
                continue
            score = overlap - 0.5 * dist
            if best is None or score > best[0]:
                best = (score, det)
        if best is not None:
            path[f] = best[1]
            box, gap = best[1]["box"], 0
        else:
            gap += 1
        f += step
    return path


def find_target(frames):
    anchor = None
    for f, row in enumerate(frames):
        for det in row:
            p = det.get("plate")
            if p and p["text"] and len(p["text"]) >= 7 and p["dist"] <= 2:
                score = p["conf"] - 0.25 * p["dist"]
                if anchor is None or score > anchor[0]:
                    anchor = (score, f, det)
    if anchor is None:
        raise RuntimeError("no plate read close to the watched plate anywhere in this cut")
    _score, f, det = anchor
    path = {f: det}
    path.update(follow(frames, f, det["box"], +1))
    path.update(follow(frames, f, det["box"], -1))
    return path


def fill_and_smooth(path, n_frames):
    """Per-frame boxes: short gaps interpolated, light smoothing against jitter."""
    boxes = [None] * n_frames
    known = sorted(path)
    for f in known:
        boxes[f] = list(path[f]["box"])
    for a, b in zip(known, known[1:]):
        if 1 < b - a <= MAX_INTERPOLATE:
            for f in range(a + 1, b):
                w = (f - a) / (b - a)
                boxes[f] = [boxes[a][i] + (boxes[b][i] - boxes[a][i]) * w for i in range(4)]
    smooth, prev = [None] * n_frames, None
    for f, box in enumerate(boxes):
        if box is None:
            prev = None
            continue
        prev = box if prev is None else [0.6 * box[i] + 0.4 * prev[i] for i in range(4)]
        smooth[f] = prev
    return smooth


def norm_xywh(box, width, height):
    return [round(box[0] / width, 4), round(box[1] / height, 4),
            round((box[2] - box[0]) / width, 4), round((box[3] - box[1]) / height, 4)]


def write_qa_sheet(clip_path, boxes, plate_boxes, lock_f, out_path):
    cap = cv2.VideoCapture(str(clip_path))
    tiles, f = [], -1
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        f += 1
        if f % 15:
            continue
        if boxes[f] is not None:
            x1, y1, x2, y2 = [int(v) for v in boxes[f]]
            cv2.rectangle(frame, (x1, y1), (x2, y2), (80, 255, 80) if f >= lock_f else (0, 215, 255), 6)
        if plate_boxes[f] is not None:
            x1, y1, x2, y2 = [int(v) for v in plate_boxes[f]]
            cv2.rectangle(frame, (x1, y1), (x2, y2), (0, 0, 255), 4)
        small = cv2.resize(frame, (480, 270))
        cv2.rectangle(small, (0, 0), (96, 32), (0, 0, 0), -1)
        cv2.putText(small, f"{f / FPS:.1f}s", (6, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (255, 255, 255), 2)
        tiles.append(small)
    cap.release()
    while len(tiles) % 6:
        tiles.append(np.zeros_like(tiles[0]))
    sheet = np.vstack([np.hstack(tiles[i:i + 6]) for i in range(0, len(tiles), 6)])
    cv2.imwrite(str(out_path), sheet, [cv2.IMWRITE_JPEG_QUALITY, 82])


def bake_stop(number, spec, args, model, reader, device, quantize, out_dir):
    src = Path(args.clips) / f"{spec['source']}.mp4"
    if not src.exists():
        raise FileNotFoundError(f"{src} not found")
    clip_name = f"stop-{number}.mp4"
    clip_path = out_dir / clip_name
    if not (args.skip_encode and clip_path.exists()):
        cut_clip(src, clip_path, spec["start"], spec["end"])

    frames, width, height = detect(clip_path, model, reader, device, quantize, args.plate)
    path = find_target(frames)
    boxes = fill_and_smooth(path, len(frames))
    plate_boxes = [path[f]["plate"]["box"] if f in path and path[f].get("plate") else None
                   for f in range(len(frames))]

    reads = [(f, path[f]["plate"]) for f in sorted(path) if path[f].get("plate") and path[f]["plate"]["text"]]
    first_ok = int(spec.get("lock_after", 0.0) * FPS)
    exact_frames = [f for f, p in reads if f >= first_ok and is_gated_read(p, 0)]
    near_frames = [f for f, p in reads if f >= first_ok and is_gated_read(p, 1)]
    if len(exact_frames) >= 3:
        # The reader's own rule (plates.PlateVote.confirmed): three frames
        # agreeing on a plate that is valid exactly as read.
        lock_f, lock_text = exact_frames[2], args.plate
        lock_conf = float(np.mean([p["conf"] for f, p in reads if f in exact_frames[:6]]))
    elif len(near_frames) >= 3:
        # Never enough full reads here. The hand-off still matches, because it
        # knows which plate to expect; what is shown is the commonest read in
        # the second around the lock, as read and never corrected.
        lock_f = near_frames[2]
        around = [p for f, p in reads if lock_f - 9 <= f <= lock_f + FPS and is_gated_read(p, 1)]
        lock_text = Counter(p["text"] for p in around).most_common(1)[0][0]
        lock_conf = float(np.mean([p["conf"] for p in around if p["text"] == lock_text]))
    else:
        raise RuntimeError(f"stop {number}: fewer than three gated reads within one character of the plate")
    exact = sum(1 for _f, p in reads if is_gated_read(p, 0))
    near = sum(1 for _f, p in reads if is_gated_read(p, 1))

    # Evidence crop: the widest plate box among the reads that agree with the
    # lock text, close to the lock.
    best_f = max((f for f, p in reads if abs(f - lock_f) <= 2 * FPS and p["text"] == lock_text
                  and is_gated_read(p, 1)), key=lambda f: path[f]["plate"]["width"])
    cap = cv2.VideoCapture(str(clip_path))
    stills = {}
    for f in range(max(best_f, lock_f) + 1):
        ok, frame = cap.read()
        if not ok:
            break
        if f in (0, best_f, lock_f):
            stills[f] = frame.copy()
    cap.release()

    cv2.imwrite(str(out_dir / f"stop-{number}-poster.jpg"), cv2.resize(stills[0], (1280, 720)),
                [cv2.IMWRITE_JPEG_QUALITY, 84])
    px1, py1, px2, py2 = path[best_f]["plate"]["box"]
    pad_x, pad_y = (px2 - px1) * 0.22, (py2 - py1) * 0.22
    crop = stills[best_f][max(0, int(py1 - pad_y)):int(py2 + pad_y), max(0, int(px1 - pad_x)):int(px2 + pad_x)]
    scale = 320 / crop.shape[1]
    cv2.imwrite(str(out_dir / f"stop-{number}-plate.jpg"),
                cv2.resize(crop, (320, max(1, int(crop.shape[0] * scale))), interpolation=cv2.INTER_CUBIC),
                [cv2.IMWRITE_JPEG_QUALITY, 92])
    bx1, by1, bx2, by2 = boxes[lock_f]
    cx, cy, half = (bx1 + bx2) / 2, (by1 + by2) / 2, max(bx2 - bx1, (by2 - by1) * 4 / 3) * 0.72
    x1, x2 = int(max(0, cx - half)), int(min(width, cx + half))
    y1, y2 = int(max(0, cy - half * 0.75)), int(min(height, cy + half * 0.75))
    cv2.imwrite(str(out_dir / f"stop-{number}-hit.jpg"), cv2.resize(stills[lock_f][y1:y2, x1:x2], (400, 300)),
                [cv2.IMWRITE_JPEG_QUALITY, 86])

    others = []
    for f, row in enumerate(frames):
        keep = []
        for det in sorted(row, key=lambda d: -area(d["box"])):
            if area(det["box"]) < 0.0015 * width * height:
                continue
            if boxes[f] is not None and iou(det["box"], boxes[f]) > 0.3:
                continue
            keep.append(norm_xywh(det["box"], width, height))
            if len(keep) == MAX_OTHERS:
                break
        others.append(keep)

    if args.qa_dir:
        Path(args.qa_dir).mkdir(parents=True, exist_ok=True)
        write_qa_sheet(clip_path, boxes, plate_boxes, lock_f, Path(args.qa_dir) / f"stop-{number}.jpg")

    covered = sum(1 for b in boxes if b is not None)
    print(f"stop {number}  {spec['source']:<18} {len(frames) / FPS:4.1f}s  followed {100 * covered / len(frames):3.0f}%  "
          f"lock {lock_f / FPS:5.2f}s  read {'exact' if lock_text == args.plate else 'one character off'} "
          f"(conf {lock_conf:.2f})  gated reads: {exact} exact, {near} within one")

    return {
        "id": number,
        "source": spec["source"],
        "clip": clip_name,
        "poster": f"stop-{number}-poster.jpg",
        "hit": f"stop-{number}-hit.jpg",
        "plateImage": f"stop-{number}-plate.jpg",
        "frames": len(frames),
        "duration": round(len(frames) / FPS, 3),
        "lock": {"frame": lock_f, "t": round(lock_f / FPS, 3), "read": lock_text,
                 "exact": lock_text == args.plate, "confidence": round(lock_conf, 3),
                 "exactReads": exact, "nearReads": near},
        "track": [norm_xywh(b, width, height) if b is not None else None for b in boxes],
        "plateBox": [norm_xywh(b, width, height) if b is not None else None for b in plate_boxes],
        "reads": [[f, p["text"], round(p["conf"], 2), p["dist"]] for f, p in reads if p["conf"] >= 0.5],
        "others": others,
    }


def check_inputs(args):
    """Stop before any model loads if a clip or ffmpeg is missing, and say which."""
    clips = Path(args.clips)
    missing = [f"{spec['source']}.mp4" for spec in STOPS if not (clips / f"{spec['source']}.mp4").exists()]
    if missing:
        raise SystemExit(f"These clips are not in {clips}:\n  " + "\n  ".join(missing)
                         + "\nPut them there, or point --clips at the folder that has them.")
    if shutil.which("ffmpeg") is None:
        raise SystemExit("ffmpeg is not on PATH. Install it (winget install Gyan.FFmpeg), open a new terminal and run this again.")
    spare = sorted({f"{source}.mp4" for source, _at in DECOYS if not (clips / f"{source}.mp4").exists()})
    if spare:
        print("Not in the clips folder, so some neighbouring cameras will show no still: " + ", ".join(spare))


def main():
    args = parse_args()
    args.plate = plates_mod.normalise(args.plate)
    check_inputs(args)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    device = tc.resolve_device(None)
    quantize, _half = tc.resolve_quantize(False, device)
    model = YOLO(args.model)
    # Gates opened right up so every read is recorded; the reader's normal
    # gates are then applied explicitly (is_gated_read) wherever a read counts.
    reader = plates_mod.PlateReader(device=device, min_plate_width_two_row=36, min_conf=0.3)

    stops = [bake_stop(i, spec, args, model, reader, device, quantize, out_dir)
             for i, spec in enumerate(STOPS, start=1)]

    decoys = []
    for i, (source, at) in enumerate(DECOYS, start=1):
        src = Path(args.clips) / f"{source}.mp4"
        if not src.exists():
            continue
        name = f"decoy-{i}.jpg"
        grab_still(src, out_dir / name, at)
        decoys.append(name)

    show = {
        "plate": args.plate,
        "fps": FPS,
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "detector": args.model,
        "stops": stops,
        "decoys": decoys,
    }
    with open(out_dir / "show.json", "w") as fh:
        json.dump(show, fh, separators=(",", ":"))
    total = sum(s["duration"] for s in stops)
    print(f"\nwrote {out_dir / 'show.json'}: {len(stops)} stops, {total:.1f}s of footage, {len(decoys)} neighbour stills")


if __name__ == "__main__":
    main()
