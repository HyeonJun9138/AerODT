"""Pictures of a GPS outage run (localize.py run): where each method put the drone on the aerial photograph, and how
far off each was over the seconds after GPS dropped out.

    python -m intelligence.training.drone_urban.visual_fix.figures <data folder> <run folder> [--title text]
    python -m intelligence.training.drone_urban.visual_fix.figures <data folder> <run folder> --summary <out.png> [--before <run folder>]

Colours follow the categorical order (dataviz palette, validated): the visual fix (filter) blue, visual odometry
orange, inertial dead reckoning aqua; the truth white on the photograph. Lines are labelled at their ends.
"""
import argparse
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

from . import matcher as mm  # noqa: E402

SURFACE, INK, INK2 = "#fcfcfb", "#0b0b0b", "#52514e"
SERIES = [("filter", "영상 위치 보정", "#2a78d6"), ("odometry", "영상 주행 거리계만", "#eb6834"),
          ("inertial", "관성 항법만", "#1baf7a")]
plt.rcParams["font.family"] = ["Malgun Gothic", "sans-serif"]
plt.rcParams["axes.unicode_minus"] = False


def track_figure(material, tracks, name, out, title):
    truth, lost = tracks["truth"], int(tracks["lost"])
    px = lambda ne: material.frame.pixel(ne[:, 0], ne[:, 1]) - material.origin
    t = px(truth)
    shown = [px(tracks[key][lost:]) for key, _, _ in SERIES]
    everything = np.vstack([t] + [s for s in shown[:2]])
    x0, y0 = np.floor(everything.min(0) - 60).astype(int)
    x1, y1 = np.ceil(everything.max(0) + 60).astype(int)
    photo = material.window(x0, y0, max(x1 - x0, y1 - y0)) if material.kind == "photo" else None
    fig, ax = plt.subplots(figsize=(8, 8), dpi=130, facecolor=SURFACE)
    if photo is not None:
        ax.imshow(photo, extent=(x0, x0 + photo.shape[1], y0 + photo.shape[0], y0))
    ax.plot(t[:, 0], t[:, 1], color="white", lw=2.4, label="실제 경로", zorder=3)
    for (key, label, colour), s in zip(SERIES[::-1], shown[::-1]):
        ax.plot(s[:, 0], s[:, 1], color=colour, lw=2, label=label, zorder=4)
    ax.scatter([t[lost, 0]], [t[lost, 1]], s=90, facecolors="none", edgecolors="white", linewidths=2, zorder=5)
    # The label on the side with room: left of the mark when it stands in the right fifth of the picture.
    right = t[lost, 0] > x0 + .8 * (x1 - x0)
    ax.annotate("GPS 끊김", (t[lost, 0], t[lost, 1]), xytext=(-10 if right else 10, -12), textcoords="offset points",
                color="white", fontsize=11, ha="right" if right else "left")
    ax.set_xlim(x0, x1)
    ax.set_ylim(y1, y0)
    ax.set_axis_off()
    ax.set_title(title, color=INK, fontsize=14, loc="left")
    ax.legend(loc="lower right", frameon=True, facecolor=SURFACE, edgecolor="#d9d8d4", fontsize=10)
    fig.tight_layout()
    fig.savefig(out / f"{name}_track.png", facecolor=SURFACE)
    plt.close(fig)


def error_figure(tracks, name, out, title):
    truth, lost, times = tracks["truth"], int(tracks["lost"]), tracks["times"]
    seconds = times[lost:] - times[lost]
    fig, ax = plt.subplots(figsize=(9, 4.6), dpi=130, facecolor=SURFACE)
    ax.set_facecolor(SURFACE)
    ends = []
    for key, label, colour in SERIES:
        error = np.linalg.norm(tracks[key][lost:] - truth[lost:], axis=1)
        error = np.maximum(error, .05)
        ax.plot(seconds, error, color=colour, lw=2, label=label)
        ends.append([np.log10(error[-1]), f"{label} {error[-1]:.1f} m", error[-1]])
    # End labels kept apart (log axis: at least 0.09 decades between them).
    ends.sort()
    for k in range(1, len(ends)):
        ends[k][0] = max(ends[k][0], ends[k - 1][0] + .09)
    for place, text, value in ends:
        ax.annotate(text, (seconds[-1], value), xytext=(seconds[-1] + seconds[-1] * .015, 10 ** place),
                    textcoords="data", color=INK2, fontsize=10, va="center")
    ax.set_yscale("log")
    ticks = [.1, .2, .5, 1, 2, 5, 10, 20, 50, 100, 200, 500]
    ax.set_yticks(ticks)
    ax.set_yticklabels([f"{v:g}" for v in ticks])
    ax.set_xlabel("GPS 끊긴 뒤 시간(초)", color=INK2)
    ax.set_ylabel("위치 오차(m)", color=INK2)
    ax.grid(True, which="major", color="#e6e5e1", lw=.8)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    for side in ("left", "bottom"):
        ax.spines[side].set_color("#c9c8c3")
    ax.tick_params(colors=INK2)
    ax.set_xlim(0, seconds[-1] * 1.22)
    ax.set_title(title, color=INK, fontsize=13, loc="left")
    ax.legend(loc="upper left", frameon=False, fontsize=10)
    fig.tight_layout()
    fig.savefig(out / f"{name}_error.png", facecolor=SURFACE)
    plt.close(fig)


# The flights of the trials, in Korean for the summary (what they fly, the light, the height).
FLIGHT_NAMES = {
    "test_24_low_crossing_day": "일감호 코스, 낮, 7 m", "test_25_standard_parking_pass_overcast": "일감호 코스, 흐림, 10 m",
    "test_26_low_crossing_dusk": "일감호 코스, 해 질 녘, 7 m",
    "geo_test_00": "캠퍼스 새 경로, 해 질 녘, 40 m", "geo_test_01": "캠퍼스 새 경로, 흐림, 44 m",
    "geo_test_02": "캠퍼스 새 경로, 낮, 50 m", "geo_test_03": "캠퍼스 새 경로, 낮, 12~32 m",
    "geo_unseen_00": "처음 가는 구역, 낮, 31~36 m", "geo_unseen_01": "처음 가는 구역, 낮, 33~36 m",
    "geo_unseen_02": "처음 가는 구역, 흐림, 39~43 m", "geo_unseen_03": "처음 가는 구역, 낮, 47~49 m",
}


def summary_figure(after, before, out, title, clean=None, after_label="영상 위치 보정, 캠퍼스 전역으로 다시 배운 모델",
                   clean_label="영상 위치 보정, 처음 가는 구역을 전혀 안 본 모델"):
    """Every flight's mean error after GPS is lost, a row a flight, a mark a method, on a log axis: the visual fix
    (`after`, a localize.py run folder), the same with the matchers learned on the lakeside only (`before`), with
    matchers that never saw the unseen block in any form (`clean`), and the visual odometry and the inertial dead
    reckoning alone (from `after`). Validated categorical colours, a distinct marker each, the fix's own values
    written beside it (the clean fix's on the right)."""
    a = {f["run"]: f for f in json.loads((Path(after) / "report.json").read_text(encoding="utf8"))["flights"]}
    b = {f["run"]: f for f in json.loads((Path(before) / "report.json").read_text(encoding="utf8"))["flights"]} if before else {}
    c = {f["run"]: f for f in json.loads((Path(clean) / "report.json").read_text(encoding="utf8"))["flights"]} if clean else {}
    names = [n for n in FLIGHT_NAMES if n in a] + [n for n in a if n not in FLIGHT_NAMES]
    marks = [("inertial", "관성 항법만", "#1baf7a", "^", a), ("odometry", "영상 주행 거리계만", "#eb6834", "s", a)]
    if b:
        marks.append(("filter", "영상 위치 보정, 일감호만 배운 모델", "#eda100", "D", b))
    if c:
        marks.append(("filter", clean_label, "#e87ba4", "p", c))
    marks.append(("filter", after_label, "#2a78d6", "o", a))
    fig, ax = plt.subplots(figsize=(10, .52 * len(names) + 1.9), dpi=130, facecolor=SURFACE)
    ax.set_facecolor(SURFACE)
    rows = np.arange(len(names))[::-1]
    for key, label, colour, marker, source in marks:
        xs = [source[n][key]["mean_m"] if n in source else np.nan for n in names]
        ax.scatter(np.maximum(xs, .1), rows, s=70, color=colour, marker=marker, label=label, zorder=3,
                   edgecolors=SURFACE, linewidths=1.5)
    for row, n in zip(rows, names):
        # The fix's values beside their own marks: the smaller on its left, the larger on its right, lifted above
        # the row where another mark stands close on that side.
        values = [(a[n]["filter"]["mean_m"], INK)] + ([(c[n]["filter"]["mean_m"], INK2)] if n in c else [])
        values.sort()
        others = [source[n][key]["mean_m"] for key, _, _, _, source in marks if n in source] if values else []
        for k, (value, ink) in enumerate(values):
            left = k == 0
            x = max(value, .1)
            crowded = any(x / 2.4 < o < x if left else x < o < x * 2.4 for o in others if abs(o - value) > 1e-9)
            ax.annotate(f"{value:.2f} m", (x, row), xytext=((-9 if left else 9), (8 if crowded else 0)),
                        textcoords="offset points", ha="right" if left else "left",
                        va="bottom" if crowded else "center", color=ink, fontsize=9.5)
        ax.axhline(row, color="#ecebe7", lw=.8, zorder=1)
    ax.set_xscale("log")
    ticks = [.1, .2, .5, 1, 2, 5, 10, 20, 50, 100, 200]
    ax.set_xticks(ticks)
    ax.set_xticklabels([f"{v:g}" for v in ticks])
    ax.set_xlim(.05, 300)
    ax.set_yticks(rows)
    ax.set_yticklabels([FLIGHT_NAMES.get(n, n) for n in names], color=INK)
    ax.set_xlabel("GPS 끊긴 동안 평균 위치 오차(m, 로그 눈금)", color=INK2)
    ax.grid(True, axis="x", which="major", color="#e6e5e1", lw=.8)
    for side in ("top", "right", "left"):
        ax.spines[side].set_visible(False)
    ax.spines["bottom"].set_color("#c9c8c3")
    ax.tick_params(colors=INK2, length=0)
    ax.set_title(title, color=INK, fontsize=13, loc="left", pad=52)
    ax.legend(loc="lower left", bbox_to_anchor=(0, 1.0), ncol=2, frameon=False, fontsize=9.5, handletextpad=.3)
    fig.tight_layout()
    fig.savefig(out, facecolor=SURFACE)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("data")
    parser.add_argument("run")
    parser.add_argument("--title", default="")
    parser.add_argument("--summary", help="Draw only the summary of every flight of the run to this file.")
    parser.add_argument("--before", help="With --summary: a run folder of the same flights with the earlier matchers.")
    parser.add_argument("--clean", help="With --summary: a run folder with matchers that never saw the unseen block.")
    args = parser.parse_args()
    run = Path(args.run)
    if args.summary:
        summary_figure(run, args.before, Path(args.summary), args.title or "GPS 끊긴 동안 평균 위치 오차", clean=args.clean)
        print(args.summary, "done")
        return
    report = json.loads((run / "report.json").read_text(encoding="utf8"))
    photo = mm.Material(args.data, "photo")
    for flight in report["flights"]:
        name = flight["run"]
        tracks = dict(np.load(run / f"{name}.npz"))
        title = args.title or FLIGHT_NAMES.get(name, name)
        track_figure(photo, tracks, name, run, f"{title}: 경로")
        error_figure(tracks, name, run, f"{title}: 위치 오차")
        print(name, "done")


if __name__ == "__main__":
    main()
