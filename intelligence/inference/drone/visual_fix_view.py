"""GPS 끊김 때 영상 위치 보정, live (2026-12-13): the down lens's picture and the aircraft's attitude in, where the
picture puts the aircraft out.

From the moment GPS is lost in a flight (the flight window's `GPS 끊김`), the page sends the down lens's pictures as it
can (JPEG, as the recorded flights kept them) with the aircraft's attitude and height, which an aircraft has without
GPS (inertial unit, compass, barometer), and where the aircraft truly is: the simulated inertial unit is the truth with
an inertial unit's drift on it (localize.inertial_drift), and the error shown is the distance from the truth. Each
picture is laid north-up on the ground (bev.ground_view) and goes through the visual position fix one exposure at a
time as the offline test runs it (localize.filter_steps): the picture's own step over the ground (odometry_step) and
the inertial unit's make the step the particles move by, as the package's `motion` says (localize.DeadReckoning:
`bias` follows the inertial unit's growing error and takes it out, and takes the picture's step only where the two
agree, which over a roof close under the lens they do not); the learned matchers' likelihoods weigh them (weigh); and
when the matches stay unsure while the particles are spread at least the package's `search_spread` (a filter sure where
it is does not follow a marginal match far away), the windows round the usual one are searched (wide_search) and half
the particles seeded where a sure match is found.

This worker runs on the urban training Python (PyTorch, with CUDA where there is a GPU, and OpenCV), in a process of
its own, so that the server needs neither:

    python -m intelligence.inference.drone.visual_fix_view [package folder]

The first line it prints says it is ready ({"ready": {...}}) or why it is not ({"error": ..., "detail": ...}). Then
each line on stdin is one request, and each answer is one line on stdout:

    {"session": s, "start": bool, "time_s": t, "truth": [north, east], "picture": base64 JPEG,
     "pose": {"heading_deg", "pitch_deg", "roll_deg", "altitude_m"}}        -> {"result": {...}}
    {"session": s, "end": true}                                            -> {"result": {"ended": true}}

North and east are site metres (geo.py). A request that cannot be answered is answered {"error": ..., "detail": ...}.
"""
import base64
import hashlib
import json
import math
import sys
import time
from collections import OrderedDict
from pathlib import Path
from types import SimpleNamespace

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
PACKAGE = ROOT / "models/visual_models/visual_fix_v1"
MANIFEST = "visual_fix.json"
# Pictures larger than this are refused (a 448 x 448 JPEG is about 60 kB).
MOST_JPEG = 1024 * 1024
# Sessions kept at once (each flight page that lost GPS is one); the one left alone longest goes first.
SESSIONS = 4


def read_manifest(package=PACKAGE):
    return json.loads((Path(package) / MANIFEST).read_text(encoding="utf-8"))


class InertialDrift:
    """localize.inertial_drift one exposure at a time: the position error of integrating an accelerometer with a
    constant bias (m/s^2, a random direction) and white noise (m/s^2 per sqrt(s)), from the moment GPS was lost."""

    def __init__(self, rng, bias=.03, noise=.02):
        self.rng, self.noise = rng, noise
        self.bias = rng.normal(0, bias, 2)
        # The moment GPS is lost has its own noise draw, which moves nothing (no time has passed): with the same
        # generator the drift is localize.inertial_drift's to the last digit.
        rng.normal(0, noise, 2)
        self.velocity = np.zeros(2)
        self.position = np.zeros(2)
        self.time = 0.

    def at(self, seconds):
        dt = seconds - self.time
        if dt > 0:
            self.time = seconds
            accel = self.bias + self.rng.normal(0, self.noise, 2) / math.sqrt(max(dt, 1e-3))
            self.velocity = self.velocity + accel * dt
            self.position = self.position + self.velocity * dt
        return self.position.copy()


class LiveMap:
    """A map the drone carries as matcher.Material has it for MapFix (map, frame, origin, metres, window), without the
    learning material's views and poses."""

    def __init__(self, folder, kind, view_size):
        from intelligence.training.drone_urban.visual_fix import geo
        folder = Path(folder)
        self.info = json.loads((folder / "map.json").read_text(encoding="utf8"))
        self.kind = kind
        self.map = np.load(folder / ("map_photo.npy" if kind == "photo" else "map_layers.npy"), mmap_mode="r")
        self.metres = self.info["metres"]
        self.frame = geo.Frame(self.info["origin"])
        self.origin = np.array([self.info["x0"] * self.info["tile"], self.info["y0"] * self.info["tile"]])
        # MapFix reads the size of the ground views it matches from the learning material's views.
        self.views = SimpleNamespace(shape=(0, view_size, view_size, 4))

    def window(self, x, y, size):
        from intelligence.training.drone_urban.visual_fix import matcher
        return matcher.Material.window(self, x, y, size)


class Track:
    """One flight's visual position fix from the moment GPS was lost: localize.filter_steps, one exposure at a time."""

    def __init__(self, fix, view, truth, time_s, seed=None):
        from intelligence.training.drone_urban.visual_fix import localize
        self.fix = fix
        seeds = np.random.SeedSequence(seed).spawn(2)
        self.rng = np.random.default_rng(seeds[0])
        # Where GPS last had the aircraft is where the particles start (filter_steps with no start error).
        self.pf = localize.ParticleFilter(truth.copy(), .5, fix.settings["particles"], self.rng)
        self.previous = view
        self.odometry, self.fused, self.inertial = truth.copy(), truth.copy(), truth.copy()
        # The simulated inertial unit draws from a generator of its own.
        self.drift = InertialDrift(np.random.default_rng(seeds[1]))
        # How the picture's step and the inertial unit's make the step the particles move by (filter_steps `motion`).
        s = fix.settings
        self.reckoning = localize.DeadReckoning(s["motion"], s["gate_m"], s["gate_rel"], s["bias_alpha"], s["bias_clip"])
        self.lost_at = self.time = time_s
        self.disagree = {name: 0 for name, _ in fix.fixes}
        self.unsure = self.steps = self.matched = self.gated = self.searches = 0
        self.used = time.monotonic()

    def step(self, view, truth, time_s, airborne):
        from intelligence.training.drone_urban.visual_fix import localize
        settings = self.fix.settings
        now_inertial = truth + self.drift.at(time_s - self.lost_at)
        inertial_step, self.inertial = now_inertial - self.inertial, now_inertial
        # The dead reckoning's limits are an exposure's of the recorded flights (12.5 a second). The page sends fewer
        # and not evenly, so with `exposure_s` each step is put in those terms before it is judged, and back after.
        dt = time_s - self.time
        scale = settings["exposure_s"] / dt if settings.get("exposure_s") and dt > 0 else 1.
        if airborne and view is not None and self.previous is not None:
            visual, response = localize.odometry_step(self.previous, view, self.fix.metres)
            self.odometry = self.odometry + visual
            step, response, gated = self.reckoning.step(visual * scale, inertial_step * scale, response)
            step = step / scale
        else:
            # No picture to step by (too low): the inertial step, less the error the dead reckoning follows.
            self.odometry = self.odometry + inertial_step
            step, response, gated = inertial_step - self.reckoning.drift / scale, .5, True
        gated = bool(gated)
        self.previous = view if airborne else None
        self.fused = self.fused + step
        a, b, c = settings["noise"]
        self.pf.predict(step, a + b * float(np.linalg.norm(step)) + c * (1 - min(1., response)))
        seen, searched = None, False
        if airborne and view is not None:
            seen = localize.weigh(self.pf, self.fix.fixes, view, self.disagree, settings["min_peak"])
            if seen:
                self.unsure = self.unsure + 1 if max(s[5] for s in seen) < .1 else 0
                searcher = self.fix.searcher
                # filter_steps `search_spread`: look wide only while the particles are spread that far (metres).
                spread = settings.get("search_spread")
                if (searcher is not None and self.unsure >= settings["lost_after"]
                        and self.unsure % settings["search_every"] == 0
                        and (spread is None or math.sqrt(max(float(np.trace(self.pf.estimate()[1])), 0.)) >= spread)):
                    searched = True
                    peak_at, peak, _ = localize.wide_search(searcher, view, self.pf.estimate()[0])
                    if peak >= .2:
                        self.pf.reseed(peak_at, 2., .5)
        self.steps += 1
        self.matched += bool(seen)
        self.gated += gated
        self.searches += searched
        self.time = time_s
        return self.report(truth, time_s, seen=seen, gated=gated, searched=searched)

    def report(self, truth, time_s, seen=None, gated=False, searched=False):
        mean, cov = self.pf.estimate()
        peak = max((float(s[5]) for s in seen), default=None) if seen else None
        distance = lambda at: round(float(np.linalg.norm(at - truth)), 3)  # noqa: E731
        return dict(north=round(float(mean[0]), 3), east=round(float(mean[1]), 3),
                    offset_m=[round(float(mean[0] - truth[0]), 3), round(float(mean[1] - truth[1]), 3)],
                    spread_m=round(math.sqrt(max(float(np.trace(cov)), 0.)), 3), error_m=distance(mean),
                    inertial_error_m=distance(self.inertial), odometry_error_m=distance(self.odometry),
                    peak=None if peak is None else round(peak, 3), matched=bool(seen), gated=gated, searched=searched,
                    seconds=round(float(time_s - self.lost_at), 3), steps=self.steps,
                    counts=dict(matched=self.matched, gated=self.gated, searches=self.searches))


class LiveFix:
    """The learned matchers of a package and the maps they match against, and a Track per session."""

    def __init__(self, package=PACKAGE, device=None):
        import torch
        from intelligence.training.drone_urban.visual_fix import localize, matcher
        self.package = Path(package)
        self.manifest = read_manifest(self.package)
        # filter_steps's defaults; the package's own settings stand over them.
        self.settings = dict(particles=1500, reach_m=40., gate_m=.75, lost_after=8, search_every=5, min_peak=0.,
                             lowest_m=3., motion="gate", gate_rel=0., bias_alpha=.03, bias_clip=.05,
                             noise=[.1, .3, .2], exposure_s=None, search_spread=None)
        self.settings.update(self.manifest.get("filter", {}))
        self.device = device or ("cuda" if torch.cuda.is_available() else "cpu")
        if self.device == "cpu":
            # The page's own computer: a matcher on its processor takes two threads, not all of them.
            torch.set_num_threads(2)
        maps = ROOT / self.manifest["maps_folder"]
        self.fixes, self.matchers = [], []
        for row in self.manifest["matchers"]:
            path = self.package / row["checkpoint"]
            if row.get("sha256") and hashlib.sha256(path.read_bytes()).hexdigest() != row["sha256"]:
                raise RuntimeError(f"Checksum mismatch: {row['checkpoint']}")
            model, saved = matcher.load(str(path), self.device)
            kind = saved["settings"]["map"]
            material = LiveMap(maps, kind, int(saved["settings"]["view"]))
            self.fixes.append((kind, localize.MapFix(material, model, self.settings["reach_m"], self.device)))
            self.matchers.append(dict(name=kind, checkpoint=row["checkpoint"], step=saved.get("step")))
        if not self.fixes:
            raise RuntimeError("No matcher in the package")
        first = self.fixes[0][1].material
        self.metres, self.view_size = first.metres, first.views.shape[1]
        # The aerial photograph's matcher where there is one looks wide (filter_steps).
        self.searcher = dict(self.fixes).get("photo") or self.fixes[0][1]
        self.sessions = OrderedDict()

    def describe(self):
        return dict(model_id=self.manifest.get("id"), device=self.device, matchers=self.matchers,
                    metres=self.metres, view=self.view_size, filter=self.settings)

    def ground(self, picture, pose):
        """The ground view (s x s x 4 uint8: RGB and the mask of what the lens saw) of a down lens picture."""
        import cv2
        from intelligence.training.drone_urban.visual_fix import bev
        lens = cv2.imdecode(np.frombuffer(picture, np.uint8), cv2.IMREAD_COLOR)
        if lens is None or lens.ndim != 3:
            raise ValueError("Invalid picture")
        if lens.shape[:2] != (bev.SIDE, bev.SIDE):
            # A lens drawn at another raster is the same pinhole at another scale.
            lens = cv2.resize(lens, (bev.SIDE, bev.SIDE), interpolation=cv2.INTER_AREA)
        picture, ok = bev.ground_view(np.ascontiguousarray(lens[..., ::-1]), pose, self.metres, self.view_size)
        view = np.zeros((self.view_size, self.view_size, 4), np.uint8)
        view[..., :3] = picture
        view[..., 3] = ok * 255
        return view

    def handle(self, request):
        session = str(request.get("session", ""))[:80]
        if not session:
            raise ValueError("No session")
        if request.get("end"):
            self.sessions.pop(session, None)
            return dict(ended=True)
        time_s = float(request["time_s"])
        truth = np.array([float(v) for v in request["truth"]], np.float64)
        source = request["pose"]
        pose = dict(heading_deg=float(source["heading_deg"]), pitch_deg=float(source.get("pitch_deg", 0.)),
                    roll_deg=float(source.get("roll_deg", 0.)), altitude_m=float(source["altitude_m"]))
        if not all(map(math.isfinite, [time_s, *truth, *pose.values()])) or truth.shape != (2,):
            raise ValueError("Invalid pose")
        picture = base64.b64decode(request["picture"], validate=True)
        if not 0 < len(picture) <= MOST_JPEG:
            raise ValueError("Unexpected picture size")
        airborne = pose["altitude_m"] >= self.settings["lowest_m"]
        view = self.ground(picture, pose) if airborne else None
        track = self.sessions.get(session)
        if request.get("start"):
            if not airborne:
                raise ValueError("Too low to start")
            track = Track(self, view, truth, time_s, request.get("seed"))
            self.sessions[session] = track
            result = dict(track.report(truth, time_s), started=True)
        elif track is None:
            # Let go (or the worker started again): the page starts the flight's filter again, and says so.
            raise ValueError("Unknown session")
        elif time_s <= track.time:
            # The same exposure again, or an older one: answered as things stand.
            result = dict(track.report(truth, time_s), stale=True)
        else:
            result = track.step(view, truth, time_s, airborne)
        self.sessions.move_to_end(session)
        while len(self.sessions) > SESSIONS:
            self.sessions.popitem(last=False)
        return result


def _worker():
    # Only the answers go to stdout; whatever the libraries say goes to stderr.
    out, sys.stdout = sys.stdout, sys.stderr

    def say(answer):
        out.write(json.dumps(answer, ensure_ascii=False) + "\n")
        out.flush()
    try:
        fix = LiveFix(Path(sys.argv[1]) if len(sys.argv) > 1 else PACKAGE)
    except Exception as error:  # noqa: BLE001 - the server is told why there is no worker
        say({"error": "model_unavailable", "detail": f"{type(error).__name__}: {error}"[:300]})
        return
    say({"ready": fix.describe()})
    for line in sys.stdin:
        if not line.strip():
            continue
        started = time.perf_counter()
        try:
            answer = {"result": fix.handle(json.loads(line))}
            answer["result"]["ms"] = round((time.perf_counter() - started) * 1000, 1)
        except (ValueError, KeyError, TypeError) as error:
            answer = {"error": "invalid_request", "detail": str(error)[:200]}
        except Exception as error:  # noqa: BLE001 - the server is told and the worker goes on
            answer = {"error": "fix_failed", "detail": f"{type(error).__name__}: {error}"[:300]}
        say(answer)


if __name__ == "__main__":
    _worker()
