"""A film of one GPS outage: what the down lens sees, where the matcher thinks that is on the map, the particle
filter's particles, and the tracks so far (truth, visual fix, odometry alone).

    python -m intelligence.training.drone_urban.visual_fix.demo_video <data folder> <checkpoint> <out.mp4> [--run test_26_low_crossing_dusk]
        [--outage 20] [--seconds 60] [--seed 0] [--also <photo matcher>] [--layout <segmenter>] [--search]

The filter is localize.filter_steps itself, with the same fixes as a localize.py run. Layout (1280 x 720): left, the
down lens's north-up ground view; middle, the map window the aerial photograph's matcher (or the structure map's)
last looked in, with its likelihood (warm) and the particles (blue dots), the truth (white ring) and the estimate
(blue ring); right, the aerial photograph of the flight with the tracks; below, each method's error so far.
"""
import argparse
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from . import localize as lz
from . import matcher as mm
from .semantic_map import colour as layer_colours

# Categorical order of figures.py (dataviz palette): visual fix blue, odometry orange, inertial aqua. BGR.
BLUE, ORANGE, AQUA, WHITE = (214, 120, 42), (52, 104, 235), (122, 175, 27), (255, 255, 255)
SURFACE, INK, INK2 = (251, 252, 252), (11, 11, 11), (78, 81, 82)
KOREAN = "C:/Windows/Fonts/malgunbd.ttf"


def texts(img, items):
    """Korean text on a BGR picture: items of (text, (x, y), size, BGR colour)."""
    picture = Image.fromarray(img[..., ::-1])
    pen = ImageDraw.Draw(picture)
    for text, xy, size, colour in items:
        pen.text(xy, text, font=ImageFont.truetype(KOREAN, size), fill=tuple(int(c) for c in colour[::-1]))
    return np.asarray(picture)[..., ::-1].copy()


def chart(width, height, seconds, series, horizon):
    """Errors so far over time on a log axis (0.2 to 200 m), one line a method."""
    img = np.full((height, width, 3), SURFACE, np.uint8)
    left, right, top, bottom = 60, width - 20, 14, height - 30
    lo, hi = math.log10(.2), math.log10(200)
    y_of = lambda v: int(bottom - (math.log10(min(max(v, .2), 200)) - lo) / (hi - lo) * (bottom - top))
    x_of = lambda t: int(left + t / horizon * (right - left))
    for v in (.5, 1, 2, 5, 10, 20, 50, 100):
        cv2.line(img, (left, y_of(v)), (right, y_of(v)), (225, 228, 230), 1)
    cv2.line(img, (left, bottom), (right, bottom), (190, 195, 200), 1)
    for errors, colour in series:
        points = [(x_of(t), y_of(e)) for t, e in zip(seconds, errors)]
        for a, b in zip(points[:-1], points[1:]):
            cv2.line(img, a, b, colour, 2, cv2.LINE_AA)
    return img, [(f"{v:g} m", (8, y_of(v) - 9), 13, INK2) for v in (.5, 1, 5, 20, 100)], (left, right, bottom, x_of)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("data")
    parser.add_argument("checkpoint")
    parser.add_argument("out")
    parser.add_argument("--run", default="test_26_low_crossing_dusk")
    parser.add_argument("--outage", type=float, default=20.)
    parser.add_argument("--seconds", type=float, default=60.)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--also", default="", help="More learned matchers (other maps), as localize.py --also.")
    parser.add_argument("--layout", help="The segmenter's checkpoint, to weigh the perceived layout too.")
    parser.add_argument("--search", action="store_true", help="Look wider when lost, as localize.py --search.")
    parser.add_argument("--motion", choices=("gate", "bias"), default="gate", help="As localize.py --motion.")
    parser.add_argument("--gate", type=float, default=.75, help="As localize.py --gate.")
    parser.add_argument("--gate-rel", type=float, default=0., help="As localize.py --gate-rel.")
    parser.add_argument("--noise", default=".1,.3,.2", help="As localize.py --noise.")
    args = parser.parse_args()
    model, saved = mm.load(args.checkpoint)
    material = mm.Material(args.data, saved["settings"]["map"], saved["settings"].get("holdout_north"))
    layers_map = np.load(Path(args.data) / "map_layers.npy", mmap_mode="r")
    photo_map = np.load(Path(args.data) / "map_photo.npy", mmap_mode="r")
    # The same fixes as localize.py run: the learned matcher, more learned matchers, the perceived layout.
    fixes = [("learned", lz.MapFix(material, model))]
    for extra in (args.also.split(",") if args.also else []):
        other, other_saved = mm.load(extra)
        kind = other_saved["settings"]["map"]
        fixes.append((kind, lz.MapFix(material if kind == saved["settings"]["map"] else mm.Material(args.data, kind), other)))
    if args.layout:
        from . import perceive
        segmenter, seg_saved = perceive.load(args.layout)
        fixes.append(("layout", perceive.LayoutFix(material, segmenter, seg_saved["settings"]["weight"], 40.)))
    shown = "photo" if "photo" in dict(fixes) else "learned"
    shown_fix = dict(fixes)[shown]
    shown_on_photo = shown == "photo" or saved["settings"]["map"] == "photo"
    rng = np.random.default_rng(args.seed)
    index = lz.flight_index(material, args.run)
    poses = material.poses[index]
    times, truth = poses[:, 6], poses[:, :2]
    lost = int(np.flatnonzero(times >= times[0] + args.outage)[0])
    end = int(min(len(index) - 1, np.searchsorted(times, times[lost] + args.seconds)))
    px = lambda ne: material.frame.pixel(np.asarray(ne)[..., 0], np.asarray(ne)[..., 1]) - material.origin
    course = px(truth[lost:end + 1])
    cx0, cy0 = np.floor(course.min(0) - 60).astype(int)
    side = int(max(np.ceil(course.max(0) + 60) - [cx0, cy0]))
    overview = cv2.resize(np.asarray(photo_map[cy0:cy0 + side, cx0:cx0 + side])[..., ::-1], (420, 420), interpolation=cv2.INTER_AREA)
    zoom = 420 / side
    to_overview = lambda ne: tuple(int(v) for v in ((px(ne) - [cx0, cy0]) * zoom))
    writer = cv2.VideoWriter(str(args.out), cv2.VideoWriter_fourcc(*"mp4v"), 12.5 / 3, (1280, 720))
    tracks = {"truth": [truth[lost]], "filter": [truth[lost]], "odometry": [truth[lost]]}
    history = {"t": [], "fix": [], "odo": [], "imu": []}
    last, latest = None, None
    steps = lz.filter_steps(material, fixes, index, lost, rng, match_every=2, gate_m=args.gate,
                            lost_after=8 if args.search else 10 ** 9, motion=args.motion, gate_rel=args.gate_rel,
                            noise=tuple(float(v) for v in args.noise.split(",")))
    for row in steps:
        k = row["k"]
        if k > end:
            break
        if row["seen"]:
            latest = next((s for s in row["seen"] if s[0] == shown), row["seen"][0])
        if (k - lost) % 3 or latest is None:
            continue
        mean, pf, current = row["mean"], row["pf"], row["view"]
        tracks["truth"].append(truth[k])
        tracks["filter"].append(mean)
        tracks["odometry"].append(row["odometry"])
        frame = np.full((720, 1280, 3), SURFACE, np.uint8)
        # Left: the down lens's ground view (black outside what the lens saw).
        frame[48:448, 20:420] = cv2.resize(current[..., :3][..., ::-1], (400, 400), interpolation=cv2.INTER_NEAREST)
        # Middle: the map window the shown matcher last looked in, its likelihood, the particles.
        name, prob, north, east, peak_at, peak = latest
        w = shown_fix.window
        x0, y0 = px(np.array([north[0, 0], east[0, 0]]))
        wx, wy = int(round(x0 - (shown_fix.view_size - 1) / 2)), int(round(y0 - (shown_fix.view_size - 1) / 2))
        source = photo_map if shown_on_photo else layers_map
        win = np.zeros((w, w, source.shape[2]), np.uint8)
        h0, w0 = source.shape[:2]
        a0, b0, a1, b1 = max(0, wx), max(0, wy), min(w0, wx + w), min(h0, wy + w)
        if a1 > a0 and b1 > b0:
            win[b0 - wy:b1 - wy, a0 - wx:a1 - wx] = source[b0:b1, a0:a1]
        picture = (win[..., ::-1] if shown_on_photo else layer_colours(win)[..., ::-1]).astype(np.float32)
        heat = cv2.resize((prob / prob.max()).astype(np.float32), (prob.shape[1] * mm.STRIDE, prob.shape[0] * mm.STRIDE),
                          interpolation=cv2.INTER_LINEAR)
        off = int((shown_fix.view_size - 1) / 2)
        heat_full = np.zeros((w, w), np.float32)
        heat_full[off:off + heat.shape[0], off:off + heat.shape[1]] = heat[:w - off, :w - off]
        coloured = cv2.applyColorMap((heat_full * 255).astype(np.uint8), cv2.COLORMAP_INFERNO)
        alpha = (heat_full[..., None] ** .7) * .75
        picture = (picture * (1 - alpha) + coloured * alpha).astype(np.uint8)
        scale = 400 / w
        middle = cv2.resize(picture, (400, 400), interpolation=cv2.INTER_AREA)
        for p in pf.p[::4]:
            q = (px(p) - [wx, wy]) * scale
            if 0 <= q[0] < 400 and 0 <= q[1] < 400:
                cv2.circle(middle, (int(q[0]), int(q[1])), 1, BLUE, -1)
        t_at = (px(truth[k]) - [wx, wy]) * scale
        e_at = (px(mean) - [wx, wy]) * scale
        cv2.circle(middle, (int(t_at[0]), int(t_at[1])), 10, WHITE, 3, cv2.LINE_AA)
        cv2.circle(middle, (int(e_at[0]), int(e_at[1])), 6, BLUE, 3, cv2.LINE_AA)
        frame[48:448, 440:840] = middle
        # Right: the flight on the aerial photograph with the tracks (the visual fix drawn last, on top).
        right = overview.copy()
        for track, colour in (("truth", WHITE), ("odometry", ORANGE), ("filter", BLUE)):
            points = [to_overview(p) for p in tracks[track]]
            for a, b in zip(points[:-1], points[1:]):
                cv2.line(right, a, b, colour, 3 if track == "truth" else 2, cv2.LINE_AA)
        frame[48:448, 860:1260] = cv2.resize(right, (400, 400), interpolation=cv2.INTER_AREA)
        # Bottom: errors so far.
        seconds = times[k] - times[lost]
        e_fix = float(np.linalg.norm(mean - truth[k]))
        e_odo = float(np.linalg.norm(row["odometry"] - truth[k]))
        e_imu = float(np.linalg.norm(row["inertial"] - truth[k]))
        history["t"].append(seconds); history["fix"].append(e_fix); history["odo"].append(e_odo); history["imu"].append(e_imu)
        plot, labels, _ = chart(820, 240, history["t"],
                                [(history["imu"], AQUA), (history["odo"], ORANGE), (history["fix"], BLUE)], args.seconds)
        frame[462:702, 440:1260] = plot
        frame = texts(frame, [
            ("아래 카메라, 북쪽 위", (20, 14), 20, INK),
            ("항공사진 매칭과 입자" if shown_on_photo else "구조 지도 매칭과 입자", (440, 14), 20, INK),
            ("비행 경로", (860, 14), 20, INK),
            (f"GPS 끊긴 뒤 {seconds:4.1f}초, 높이 {poses[k, 2]:.0f} m", (20, 470), 24, INK),
            (f"영상 위치 보정 {e_fix:5.1f} m", (20, 520), 24, BLUE),
            (f"영상 주행 거리계만 {e_odo:5.1f} m", (20, 566), 24, ORANGE),
            (f"관성 항법만 {e_imu:5.1f} m", (20, 612), 24, AQUA),
            ("흰 고리 실제, 파란 고리 추정", (20, 662), 21, INK),
        ] + [(text, (440 + x, 462 + y), size, colour) for text, (x, y), size, colour in labels])
        writer.write(frame)
        last = frame
    writer.release()
    if last is not None:
        cv2.imwrite(str(Path(args.out).with_suffix(".jpg")), last)
    print(args.out, "written")


if __name__ == "__main__":
    main()
