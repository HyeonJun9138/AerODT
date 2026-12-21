"""GPS 끊김 때 영상 기반 위치 보정 (visual position fix), 2026-12-13.

While GPS works the drone knows where it is. When it drops out, three things carry on:

1. Dead reckoning. Inertial (IMU) integration drifts with the square of time; the down lens's own motion over the
   ground (visual odometry: phase correlation of consecutive north-up ground views, scaled by altitude) drifts with
   time. Both are simulated here from the recorded flight: the inertial drift as an accelerometer bias and noise, the
   odometry measured from the pictures themselves.
2. Map matching. Around where the drone thinks it is, the learned matcher (matcher.py) scores every position of a
   +-42 m window of the map it carries (the vector map of roads, walks, kerbs, marks, the lake, buildings and trees,
   or the aerial photograph) for the ground view the lens sees now: a likelihood over the window.
3. A particle filter. Particles move with the odometry (and its uncertainty), are weighed by the matcher's
   likelihood, and resampled; their mean and spread are the estimate and its uncertainty, which is what the drone's
   navigation is corrected with, as it would be with a GPS fix. A view the matcher cannot place (a flat likelihood:
   water, a road with nothing on it) only moves the particles.

    python -m intelligence.training.drone_urban.visual_fix.localize run <data folder> <checkpoint> <out folder>
        [--runs test_24_low_crossing_day,...] [--outage 20] [--particles 1500] [--start-error 0]
"""
import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
import torch

from . import matcher as mm


# ---- dead reckoning ------------------------------------------------------------------------------------------------

def gradient(view):
    gray = cv2.cvtColor(view[..., :3], cv2.COLOR_RGB2GRAY).astype(np.float32)
    return np.hypot(cv2.Sobel(gray, cv2.CV_32F, 1, 0), cv2.Sobel(gray, cv2.CV_32F, 0, 1))


def odometry_step(previous, current, metres):
    """How far the drone moved between two ground views (north, east, metres) and how sure the correlation is.

    The views are centred on the drone, so the edge of what the lens saw stands still in them while the ground moves:
    the gradients are taken only well inside both views (an eroded, softened mask), or that still edge pulls the
    answer towards no motion at all."""
    seen = ((previous[..., 3] > 127) & (current[..., 3] > 127)).astype(np.uint8)
    if seen.mean() < .1:
        return np.zeros(2), 0.
    inner = cv2.erode(seen, np.ones((9, 9), np.uint8))
    ga, gb = gradient(previous), gradient(current)
    # Nine overlapping pieces, each correlated on its own, and the median of their shifts weighed by how sure each
    # is: a bus or a car going its own way moves one or two pieces, not the ground under all of them (2026-12-13:
    # one correlation over the whole view read 1.3 to 1.5 times the true step on a busy road).
    size = seen.shape[0]
    piece = size // 2
    shifts, weights = [], []
    for top in np.linspace(0, size - piece, 3).astype(int):
        for left in np.linspace(0, size - piece, 3).astype(int):
            m = inner[top:top + piece, left:left + piece]
            if m.mean() < .6:
                continue
            window = cv2.GaussianBlur(m.astype(np.float32), (0, 0), 3.) * m
            (sx, sy), response = cv2.phaseCorrelate(ga[top:top + piece, left:left + piece] * window,
                                                    gb[top:top + piece, left:left + piece] * window)
            shifts.append((sx, sy))
            weights.append(max(response, 1e-3))
    if not shifts:
        return np.zeros(2), 0.
    shifts, weights = np.array(shifts), np.array(weights)

    def weighted_median(values):
        order = np.argsort(values)
        cumulative = np.cumsum(weights[order])
        return values[order][np.searchsorted(cumulative, cumulative[-1] / 2)]
    sx, sy = weighted_median(shifts[:, 0]), weighted_median(shifts[:, 1])
    # The ground moves the other way from the drone: east is +x, north is -y in the picture.
    return np.array([sy * metres, -sx * metres]), float(np.median(weights))


def inertial_drift(times, rng, bias=.03, noise=.02):
    """Position error (north, east) of integrating an accelerometer with a constant bias (m/s^2, random direction) and
    white noise (m/s^2 per sqrt(s)), from time 0: the dead reckoning a drone has with nothing else."""
    dt = np.diff(times, prepend=times[0])
    b = rng.normal(0, bias, 2)
    accel = b[None] + rng.normal(0, noise, (len(times), 2)) / np.sqrt(np.maximum(dt, 1e-3))[:, None]
    velocity = np.cumsum(accel * dt[:, None], 0)
    return np.cumsum(velocity * dt[:, None], 0)


# ---- map matching --------------------------------------------------------------------------------------------------

class MapFix:
    """The matcher's likelihood over the window around a prior position."""

    def __init__(self, material, model, reach_m=40., device="cuda"):
        self.material, self.model, self.device = material, model, device
        self.reach = reach_m / material.metres
        self.view_size = material.views.shape[1]
        self.window = int(self.view_size + 2 * math.ceil(self.reach / mm.STRIDE) * mm.STRIDE)

    def site_to_pixel(self, n, e):
        return self.material.frame.pixel(n, e) - self.material.origin

    def pixel_to_site(self, x, y):
        return self.material.frame.site(np.asarray(x) + self.material.origin[0], np.asarray(y) + self.material.origin[1])

    @torch.no_grad()
    def likelihood(self, view, prior):
        """(probabilities P x P, site north of each cell P x P, site east P x P) for a ground view (s x s x 4, uint8)
        around the prior (north, east). The best raw score of the window is kept as `self.best`, to compare windows."""
        x, y = self.site_to_pixel(*prior)
        wx, wy = int(np.floor(x - self.window / 2)), int(np.floor(y - self.window / 2))
        win = self.material.window(wx, wy, self.window)
        v = np.concatenate([view[..., :3] / 255., (view[..., 3:] > 127)], 2).astype(np.float32).transpose(2, 0, 1)
        scores = self.model(torch.from_numpy(v)[None].to(self.device),
                            mm.to_device(torch.from_numpy(np.ascontiguousarray(win.transpose(2, 0, 1)))[None], self.device))[0].float()
        self.best = float(scores.max())
        p = torch.softmax(scores.reshape(-1), 0).reshape(scores.shape).cpu().numpy()
        cells = np.arange(p.shape[0]) * mm.STRIDE + (self.view_size - 1) / 2
        cx, cy = np.meshgrid(wx + cells, wy + cells)
        site = self.pixel_to_site(cx, cy)
        return p, site[..., 0], site[..., 1]


def summary(p, north, east):
    """Mean, covariance and peak of a likelihood grid."""
    mean = np.array([(p * north).sum(), (p * east).sum()])
    d = np.stack([north - mean[0], east - mean[1]], -1)
    cov = np.einsum("ij,ijk,ijl->kl", p, d, d)
    k = np.unravel_index(int(p.argmax()), p.shape)
    return mean, cov, np.array([north[k], east[k]]), float(p.max())


def wide_search(fix, view, centre, rings=1):
    """The view matched in the windows round the usual one as well ((2 rings + 1)^2 windows side by side, each as far
    as the matcher reaches), for when the filter may have left the window the truth is in: (peak position, peak
    likelihood, best raw score) of the window that scores best."""
    span = 2 * fix.reach * fix.material.metres
    best = None
    for i in range(-rings, rings + 1):
        for j in range(-rings, rings + 1):
            prob, north, east = fix.likelihood(view, centre + span * np.array([i, j]))
            _, _, peak_at, peak = summary(prob, north, east)
            if best is None or fix.best > best[2]:
                best = (peak_at, peak, fix.best)
    return best


# ---- particle filter -----------------------------------------------------------------------------------------------

class ParticleFilter:
    def __init__(self, start, spread, count, rng):
        self.rng = rng
        self.p = start[None] + rng.normal(0, spread, (count, 2))
        self.w = np.full(count, 1 / count)

    def predict(self, step, sigma):
        self.p += step[None] + self.rng.normal(0, sigma, self.p.shape)

    def update(self, prob, north, east, floor=.2, temper=.5):
        """Weigh the particles by the likelihood grid (nearest cell), softened: a floor under it and a power below one,
        so that one wrong match (the views of a road look alike along it) moves the particles but cannot take them
        all (2026-12-13: with the raw softmax a few wrong peaks in a row ran the filter 20 m off)."""
        n0, e0 = north[0, 0], east[0, 0]
        dn = north[1, 0] - north[0, 0]
        de = east[0, 1] - east[0, 0]
        i = np.round((self.p[:, 0] - n0) / dn).astype(int)
        j = np.round((self.p[:, 1] - e0) / de).astype(int)
        inside = (i >= 0) & (i < prob.shape[0]) & (j >= 0) & (j < prob.shape[1])
        like = np.full(len(self.p), floor)
        like[inside] = floor + (prob[i[inside], j[inside]] / prob.max()) ** temper
        self.w *= like
        total = self.w.sum()
        if not np.isfinite(total) or total <= 0:
            self.w[:] = 1 / len(self.w)
        else:
            self.w /= total
        if 1 / (self.w ** 2).sum() < len(self.w) / 2:
            self.resample()

    def reseed(self, centre, spread, share):
        """Put a share of the particles (the lightest) around a place the map keeps pointing to: the way back when the
        filter has settled somewhere wrong (sensor resetting)."""
        count = int(len(self.p) * share)
        lightest = np.argsort(self.w)[:count]
        self.p[lightest] = centre[None] + self.rng.normal(0, spread, (count, 2))
        self.w[lightest] = np.median(self.w)
        self.w /= self.w.sum()

    def resample(self):
        n = len(self.w)
        positions = (self.rng.random() + np.arange(n)) / n
        index = np.minimum(np.searchsorted(np.cumsum(self.w), positions), n - 1)
        self.p, self.w = self.p[index], np.full(n, 1 / n)

    def estimate(self):
        mean = (self.w[:, None] * self.p).sum(0)
        d = self.p - mean
        return mean, (self.w[:, None, None] * d[:, :, None] * d[:, None, :]).sum(0)



def weigh(pf, fixes, view, disagree, min_peak=0., strong_peak=.2, sure=.1):
    """Weigh the particle filter by each fix's likelihood for this view, in turn. A sure match (likelihood peak at
    least `strong_peak`) that agrees with where the filter is (within three sigma and 2 m) weighs in fully; any other
    only a little, so that a wrong one cannot take the filter away (2026-12-13: weighing every match softly, the
    filter's error was twice the matcher's own on the course it learned; weighing every match fully, a few wrong
    peaks ran it 20 m off). A sure match far from the filter three times running seeds particles there.
    `disagree`: a count per fix name, kept between calls. Returns (name, prob, north, east, peak_at, peak) per fix."""
    seen = []
    for name, fix in fixes:
        mean, cov = pf.estimate()
        prob, north, east = fix.likelihood(view, mean)
        fix_mean, fix_cov, peak_at, peak = summary(prob, north, east)
        seen.append((name, prob, north, east, peak_at, peak))
        if peak < min_peak:
            continue
        sigma = math.sqrt(max(np.trace(cov), 0) / 2)
        agrees = np.linalg.norm(peak_at - mean) < 3 * sigma + 2
        # A fix may be trusted less (fix.strong False: only ever weighed softly) and may not move the filter by
        # itself (fix.reseeds False): the perceived layout is one such, a straight road looking much the same all
        # along it (2026-12-13: allowed both, it took the filter 16 m off on two flights of three).
        if peak >= strong_peak and agrees and getattr(fix, "strong", True):
            pf.update(prob, north, east, floor=.02, temper=1.)
        else:
            pf.update(prob, north, east)
        far = np.linalg.norm(peak_at - mean) > 4 * sigma + 3
        disagree[name] = disagree.get(name, 0) + 1 if (far and peak >= sure and getattr(fix, "reseeds", True)) else 0
        if disagree[name] >= 3:
            pf.reseed(peak_at, 1.5, .3)
            disagree[name] = 0
    return seen

# ---- one flight ----------------------------------------------------------------------------------------------------

def flight_index(material, run_name):
    runs = material.frames["runs"]
    k = next(i for i, r in enumerate(runs) if r["name"] == run_name)
    index = np.flatnonzero(material.poses[:, 7] == k)
    return index[np.argsort(material.poses[index, 6])]


class DeadReckoning:
    """The step the particles move by, from the picture's own step (visual odometry) and the inertial unit's.

    `gate` (as first made): the picture's step unless it is more than `gate_m` from the inertial step, then the
    inertial step. `bias` (2026-12-13 evening): the inertial step's slowly growing error (its velocity error, an
    accelerometer bias integrated) is followed and taken out; the picture's step is used only where it agrees with
    that corrected inertial step within `gate_m` and `rel` of its length, else the corrected inertial step. Over a
    roof close under the lens the picture's step is the roof's, a few tenths of a metre to more than a metre wrong an
    exposure, which the 0.75 m gate let through.

    The error is followed by every exposure's inertial-minus-picture step, each moving it by `alpha` of the
    difference cut to `clip` metres: a roof's wrong steps cannot drag it far, and an error that has outgrown the
    band is still followed back into it. Followed only from the exposures that agreed, it could fall outside the
    band once and never take a picture's step again (2026-12-13: one flight in four runs set 950 to 1,000 of its
    1,000 steps aside); clipped, the worst flight's 5-second drift on the recorded tracks fell from 28 to 55 m to
    9 m, and the step error inside the filter's drift episodes from 0.33 m (the gate) to 0.05 m an exposure."""

    def __init__(self, mode="gate", gate_m=.75, rel=0., alpha=.03, clip=.05):
        self.mode, self.gate_m, self.rel, self.alpha, self.clip = mode, gate_m, rel, alpha, clip
        self.drift = np.zeros(2)

    def step(self, visual, inertial, response):
        """(step, response, set aside): the step to move by, how sure it is, and whether the picture's was set aside."""
        if self.mode == "gate":
            if np.linalg.norm(visual - inertial) > self.gate_m:
                return inertial, .5, True
            return visual, response, False
        corrected = inertial - self.drift
        residual = (inertial - visual) - self.drift
        size = float(np.linalg.norm(residual))
        if size > self.clip:
            residual = residual * (self.clip / size)
        self.drift = self.drift + self.alpha * residual
        if np.linalg.norm(visual - corrected) < self.gate_m + self.rel * np.linalg.norm(corrected):
            return visual, response, False
        return corrected, .5, True


def filter_steps(material, fixes, index, lost, rng, particles=1500, start_error=0., match_every=1, min_peak=0.,
                 gate_m=.75, lost_after=8, search_every=5, motion="gate", gate_rel=0., bias_alpha=.03,
                 noise=(.1, .3, .2), bias_clip=.05, confirm_m=None, search_spread=None, search_margin=None):
    """The filter through one flight from the exposure GPS is lost at (`lost`, a position in `index`), one exposure at
    a time: a dict per exposure after it (k, the odometry and inertial and fused dead reckoning, the particle filter,
    and what the fixes saw when it matched). `fixes`: (name, fix) pairs whose likelihood(view, prior) weigh the
    particles in turn (the learned matchers, the perceived layout).

    The particles move with the picture's own step unless it is more than `gate_m` from what the inertial unit says
    for the same exposure (then with the inertial step): over a roof close under the lens the picture's step is the
    roof's, several times the ground's (2026-12-13, the campus-wide flights at 40 m: 1.5 m an exposure, 50 to 100 m
    in a minute). When `lost_after` matches in a row are unsure (likelihood peak under 0.1), every `search_every`-th
    match also looks in the eight windows round the usual one (wide_search) and seeds half the particles where a sure
    match is found: the way back once the truth has left the window.

    `motion`, `gate_rel` and `bias_alpha` choose the dead reckoning (DeadReckoning: "gate" as above, or "bias"), and
    `noise` (a, b, c) the particles' spread an exposure, a + b x step length + c x (1 - the step's sureness).

    With `confirm_m`, a wide search's sure match seeds particles only when the next wide search finds one again
    within `confirm_m` metres of it carried on by the dead reckoning since: a lone marginal match far away is not
    enough (2026-12-13: under a strong change of the ground's look the filter, 1.9 m off and sure of itself, was
    unsure of eight matches in a row over trees; one wide search found 0.214 forty metres away and half the
    particles went there, a 39 m jump for 0.3 s).

    Two more ways to look wide only when the filter may truly be lost: `search_spread` (metres) looks only while the
    particles are spread at least that far, and `search_margin` seeds only when the wide search's best window scores
    at least that much (raw score) above the window round the estimate. Both off by default."""
    poses = material.poses[index]
    times, truth = poses[:, 6], poses[:, :2]
    views = material.views
    drift = inertial_drift(times - times[lost], rng)
    odo = truth[lost].copy() + rng.normal(0, start_error, 2) if start_error else truth[lost].copy()
    pf = ParticleFilter(odo, max(start_error, .5), particles, rng)
    previous = np.asarray(views[index[lost]])
    disagree = {name: 0 for name, _ in fixes}
    fused, inertial, unsure = odo.copy(), truth[lost].copy(), 0
    candidate = None  # a wide search's sure match waiting for a second one (confirm_m): where, and fused then
    reckoning = DeadReckoning(motion, gate_m, gate_rel, bias_alpha, bias_clip)
    # The aerial photograph's matcher where there is one looks wide: it places views of ground it never learned best.
    searcher = dict(fixes).get("photo") or dict(fixes).get("learned")
    for k in range(lost + 1, len(index)):
        current = np.asarray(views[index[k]])
        step, response = odometry_step(previous, current, material.metres)
        previous = current
        odo = odo + step
        now_inertial = truth[k] + drift[k] - drift[lost]
        inertial_step, inertial = now_inertial - inertial, now_inertial
        step, response, gated = reckoning.step(step, inertial_step, response)
        fused = fused + step
        pf.predict(step, noise[0] + noise[1] * float(np.linalg.norm(step)) + noise[2] * (1 - min(1., response)))
        seen, searched = None, False
        if (k - lost) % match_every == 0:
            seen = weigh(pf, fixes, current, disagree, min_peak)
            if seen:
                unsure = unsure + 1 if max(s[5] for s in seen) < .1 else 0
                if not unsure:
                    candidate = None
                spread_now = math.sqrt(max(np.trace(pf.estimate()[1]), 0))
                if (searcher is not None and unsure >= lost_after and unsure % search_every == 0 and
                        (search_spread is None or spread_now >= search_spread)):
                    searched = True
                    estimate_now = pf.estimate()[0]
                    centre_best = None
                    if search_margin is not None:
                        searcher.likelihood(current, estimate_now)
                        centre_best = searcher.best
                    peak_at, peak, best = wide_search(searcher, current, estimate_now)
                    if peak >= .2 and (centre_best is None or best - centre_best >= search_margin):
                        confirmed = confirm_m is None or (
                            candidate is not None and np.linalg.norm(peak_at - (candidate[0] + fused - candidate[1])) <= confirm_m)
                        if confirmed:
                            pf.reseed(peak_at, 2., .5)
                            candidate = None
                        else:
                            candidate = (peak_at.copy(), fused.copy())
        mean, cov = pf.estimate()
        yield dict(k=k, view=current, odometry=odo.copy(), inertial=inertial.copy(), fused=fused.copy(), gated=gated,
                   mean=mean, spread=math.sqrt(max(np.trace(cov), 0)), seen=seen, searched=searched, pf=pf)


def run_flight(material, fixes, run_name, outage_s, particles, rng, start_error=0., match_every=1, min_peak=0.,
               holdout_north=None, gate_m=.75, lost_after=8, search_every=5, **motion):
    """One flight with GPS lost from `outage_s` on (filter_steps), as a report of each track's error and the tracks."""
    index = flight_index(material, run_name)
    poses = material.poses[index]
    times, truth = poses[:, 6], poses[:, :2]
    lost = np.flatnonzero(times >= times[0] + outage_s)[0]
    track = {k: np.repeat(truth[:1], len(index), 0).copy() for k in ("inertial", "odometry", "fused", "fix_peak", "filter")}
    for name in track:
        track[name][:lost + 1] = truth[:lost + 1]
    spread = np.zeros(len(index))
    matched = np.zeros(len(index), bool)
    gated = searched = 0
    for row in filter_steps(material, fixes, index, lost, rng, particles, start_error, match_every, min_peak,
                            gate_m, lost_after, search_every, **motion):
        k = row["k"]
        for name in ("inertial", "odometry", "fused"):
            track[name][k] = row[name]
        track["filter"][k] = row["mean"]
        track["fix_peak"][k] = row["seen"][0][4] if row["seen"] else track["fix_peak"][k - 1]
        matched[k] = bool(row["seen"])
        spread[k] = row["spread"]
        gated += row["gated"]
        searched += row["searched"]
    errors = {name: np.linalg.norm(track[name] - truth, axis=1) for name in track}
    after = slice(lost + 1, None)
    report = dict(run=run_name, outage_from_s=round(float(times[lost] - times[0]), 1), frames=int(len(index) - lost - 1),
                  seconds=round(float(times[-1] - times[lost]), 1), matched_share=round(float(matched[after].mean()), 3),
                  gated_steps=int(gated), wide_searches=int(searched))
    for name, e in errors.items():
        report[name] = dict(mean_m=round(float(e[after].mean()), 2), p95_m=round(float(np.quantile(e[after], .95)), 2),
                            max_m=round(float(e[after].max()), 2), final_m=round(float(e[-1]), 2))
    if holdout_north is not None:
        # Where the matcher never learned: the part of the course north of the held-out line.
        unseen = np.zeros(len(index), bool)
        unseen[lost + 1:] = truth[lost + 1:, 0] > holdout_north
        if unseen.any():
            report["unseen_area"] = dict(frames=int(unseen.sum()), **{name: dict(mean_m=round(float(e[unseen].mean()), 2),
                                         p95_m=round(float(np.quantile(e[unseen], .95)), 2)) for name, e in errors.items()})
    return report, dict(times=times, truth=truth, lost=lost, spread=spread, matched=matched, **track)


def run(args):
    model, saved = mm.load(args.checkpoint)
    material = mm.Material(args.data, saved["settings"]["map"], saved["settings"].get("holdout_north"))
    if args.appearance:
        # The ground as a real camera on another day would see it (appearance.py): every fix and the odometry see
        # the changed view, the maps stay as they are.
        from .appearance import AppearanceViews
        material.views = AppearanceViews(material.views, material.poses, args.appearance, args.appearance_seed)
    fixes = []
    if args.matchers in ("learned", "both"):
        fixes.append(("learned", MapFix(material, model, args.reach)))
        # More learned matchers against other maps of the same ground (--also): the aerial photograph beside the
        # vector layers, each a likelihood of its own.
        for extra in (args.also.split(",") if args.also else []):
            other, other_saved = mm.load(extra)
            kind = other_saved["settings"]["map"]
            other_material = material if kind == saved["settings"]["map"] else mm.Material(args.data, kind)
            fixes.append((kind, MapFix(other_material, other, args.reach)))
    if args.matchers in ("layout", "both"):
        from . import perceive
        segmenter, seg_saved = perceive.load(args.layout)
        fixes.append(("layout", perceive.LayoutFix(material, segmenter, seg_saved["settings"]["weight"], args.reach)))
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(args.seed)
    reports = []
    runs = args.runs.split(",") if args.runs else [r["name"] for r in material.frames["runs"] if r["split"] == "test"]
    for name in runs:
        if args.rng_per_flight:
            # Each flight its own generator from the seed and its name: the same start error and inertial error for
            # it whatever matchers run and whatever flights come before (2026-12-13: with one generator for all, two
            # matchers drew 21.7 and 49.9 m of start error for the same flight).
            import zlib
            rng = np.random.default_rng([args.seed, zlib.crc32(name.encode())])
        report, tracks = run_flight(material, fixes, name, args.outage, args.particles, rng, args.start_error,
                                    args.match_every, args.min_peak, saved["settings"].get("holdout_north"),
                                    gate_m=args.gate, lost_after=args.lost_after if args.search else 10 ** 9,
                                    motion=args.motion, gate_rel=args.gate_rel, bias_alpha=args.bias_alpha,
                                    noise=tuple(float(v) for v in args.noise.split(",")), bias_clip=args.bias_clip,
                                    confirm_m=args.confirm_wide, search_spread=args.search_spread,
                                    search_margin=args.search_margin)
        reports.append(report)
        np.savez_compressed(out / f"{name}.npz", **{k: v for k, v in tracks.items()})
        print(json.dumps(report, ensure_ascii=False), flush=True)
    (out / "report.json").write_text(json.dumps(dict(settings=vars(args), map=saved["settings"]["map"], flights=reports),
                                                indent=1, ensure_ascii=False) + "\n", encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    r = sub.add_parser("run")
    r.add_argument("data")
    r.add_argument("checkpoint")
    r.add_argument("out")
    r.add_argument("--runs", default="")
    r.add_argument("--outage", type=float, default=20., help="Seconds into the flight GPS drops out, for the rest of it.")
    r.add_argument("--particles", type=int, default=1500)
    r.add_argument("--start-error", type=float, default=0., help="Metres off the estimate is when GPS drops out.")
    r.add_argument("--match-every", type=int, default=2, help="Match the map every n-th exposure (12.5 a second).")
    r.add_argument("--min-peak", type=float, default=0., help="Leave out matches whose likelihood peak is below this.")
    r.add_argument("--reach", type=float, default=40.)
    r.add_argument("--seed", type=int, default=0)
    r.add_argument("--matchers", choices=("learned", "layout", "both"), default="learned",
                   help="Which likelihoods weigh the particles: the learned matcher, the perceived layout, or both.")
    r.add_argument("--layout", help="The segmenter's checkpoint (perceive.py) for --matchers layout or both.")
    r.add_argument("--also", default="", help="More learned matchers' checkpoints (other maps), comma separated.")
    r.add_argument("--gate", type=float, default=.75, help="Metres an exposure's picture step may differ from the "
                   "inertial step before the inertial one is used (a large number: the picture alone).")
    r.add_argument("--search", action="store_true", help="Look in the windows round the usual one when lost.")
    r.add_argument("--motion", choices=("gate", "bias"), default="gate",
                   help="Dead reckoning (DeadReckoning): the picture gated by the inertial step, or with the inertial "
                   "step's growing error followed and taken out.")
    r.add_argument("--gate-rel", type=float, default=0., help="With --motion bias: the gate's share of the step length.")
    r.add_argument("--bias-alpha", type=float, default=.03, help="With --motion bias: how fast the error is followed.")
    r.add_argument("--bias-clip", type=float, default=.05, help="With --motion bias: the most one exposure moves it (m).")
    r.add_argument("--appearance", choices=("weak", "medium", "strong"), help="Change every ground view as a real "
                   "camera on another day would see it (appearance.py), at this strength.")
    r.add_argument("--appearance-seed", type=int, default=0, help="With --appearance: which day.")
    r.add_argument("--confirm-wide", type=float, help="Seed particles from a wide search only when the next one finds "
                   "the same place again within this many metres (filter_steps confirm_m).")
    r.add_argument("--search-spread", type=float, help="Look wide only while the particles spread at least this far (m).")
    r.add_argument("--rng-per-flight", action="store_true", help="A random generator of its own for every flight (the "
                   "same start and inertial errors for it whatever runs with it).")
    r.add_argument("--search-margin", type=float, help="Seed from a wide search only when its window scores at least "
                   "this much above the estimate's window (raw score).")
    r.add_argument("--noise", default=".1,.3,.2", help="The particles' spread an exposure: a,b,c of a + b x step + "
                   "c x (1 - sureness).")
    r.add_argument("--lost-after", type=int, default=8, help="With --search: unsure matches in a row before looking.")
    args = parser.parse_args()
    run(args)
