"""Depth sensors that look at the deck: rays cast at the scene's shapes, with noise, gaps and clutter.

The rig comes from the model package ``landing_assist_sensors`` (mounts, fields of view, ray counts,
ranges, noise). A sweep casts every healthy sensor's rays at one time and returns what each saw as a
``SensorSweep``. Conditions change what comes back: fog shortens the range and loses returns, rotor
downwash lifts dust that returns from just above the deck, rain returns from the air, a fault silences
a sensor. Delays are not applied here; each sweep says when it was measured and how late the data link
makes it (the episode decides when perception gets it).
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from digital_twin.contracts.landing_assist import SensorSweep

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_RIG = ROOT / "digital_twin/model_library/packages/landing_assist_sensors/v1/sensor_rig.json"

# The vehicle's reference point stands this high above where it touches down.
BODY_HEIGHT_M = 1.4
# Ids a ray can report besides an object's: the deck or the ground below it, and clutter.
SURFACE, CLUTTER, NOTHING = -1, -2, -3
# The vehicle itself, as the site lidar sees it (it is not in the scene's objects).
SELF_ID = 0
INF = np.inf


def _rotation(yaw_deg, pitch_deg, roll_deg=0.):
    """Body (x forward, y left, z up) to deck: yaw about z, nose up by pitch, right wing down by roll."""
    y, p, r = map(math.radians, (yaw_deg, pitch_deg, roll_deg))
    cz, sz, cp, sp, cr, sr = math.cos(y), math.sin(y), math.cos(-p), math.sin(-p), math.cos(r), math.sin(r)
    rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    ry = np.array([[cp, 0, sp], [0, 1, 0], [-sp, 0, cp]])
    rx = np.array([[1, 0, 0], [0, cr, -sr], [0, sr, cr]])
    return rz @ ry @ rx


@dataclass(frozen=True)
class SensorSpec:
    id: str
    label: str
    kind: str
    mount: tuple[float, float, float]
    directions: np.ndarray          # unit rays in the mount frame (camera) or the deck frame (site lidar)
    range_m: tuple[float, float]
    sigma_m: float
    per_m: float
    dropout: float
    link_latency_s: float
    fov_deg: tuple[float, float]
    yaw_deg: float
    pitch_deg: float

    @property
    def onboard(self):
        return self.kind != "site_lidar"


def _camera_rays(spec):
    horizontal, vertical = (math.radians(v) for v in spec["fov_deg"])
    nh, nv = spec["rays"]
    a = np.tan(np.linspace(-horizontal / 2, horizontal / 2, nh))
    e = np.tan(np.linspace(-vertical / 2, vertical / 2, nv))
    aa, ee = np.meshgrid(a, e)
    d = np.stack([np.ones_like(aa), aa, ee], axis=-1).reshape(-1, 3)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    return _rotation(spec.get("yaw_deg", 0.), spec.get("pitch_deg", 0.)) @ d.T


def _lidar_rays(spec):
    na, ne = spec["rays"]
    az = np.radians(np.linspace(spec["azimuth_deg"][0], spec["azimuth_deg"][1], na, endpoint=False))
    el = np.radians(np.linspace(spec["elevation_deg"][0], spec["elevation_deg"][1], ne))
    aa, ee = np.meshgrid(az, el)
    d = np.stack([np.cos(ee) * np.cos(aa), np.cos(ee) * np.sin(aa), np.sin(ee)], axis=-1).reshape(-1, 3)
    return d.T


class SensorRig:
    def __init__(self, document):
        self.document = document
        self.rate_hz = float(document.get("rate_hz", 5))
        self.envelope_radius_m = float(document.get("envelope_radius_m", 6.))
        specs = []
        for spec in document["sensors"]:
            lidar = spec["kind"] == "site_lidar"
            noise = spec.get("noise", {})
            specs.append(SensorSpec(
                id=spec["id"], label=spec.get("label", spec["id"]), kind=spec["kind"],
                mount=tuple(spec["site_mount_m"] if lidar else spec["mount_m"]),
                directions=(_lidar_rays(spec) if lidar else _camera_rays(spec)).T.copy(),
                range_m=tuple(spec["range_m"]), sigma_m=float(noise.get("sigma_m", .02)),
                per_m=float(noise.get("per_m", .002)), dropout=float(spec.get("dropout", 0.)),
                link_latency_s=float(spec.get("link_latency_s", 0.)),
                fov_deg=tuple(spec.get("fov_deg", (360, 0))), yaw_deg=float(spec.get("yaw_deg", 0.)),
                pitch_deg=float(spec.get("pitch_deg", 0.))))
        self.sensors = tuple(specs)
        self.by_id = {spec.id: spec for spec in specs}

    @classmethod
    def load(cls, path=DEFAULT_RIG):
        return cls(json.loads(Path(path).read_text(encoding="utf-8")))

    def describe(self):
        return [{"id": spec.id, "label": spec.label, "kind": spec.kind, "onboard": spec.onboard,
                 "mount_m": list(spec.mount), "fov_deg": list(spec.fov_deg), "yaw_deg": spec.yaw_deg,
                 "pitch_deg": spec.pitch_deg, "range_m": list(spec.range_m), "link_latency_s": spec.link_latency_s,
                 "rays": int(len(spec.directions))} for spec in self.sensors]

    def sensor_origin(self, spec, pose):
        if not spec.onboard:
            return np.asarray(spec.mount, dtype=float), np.eye(3)
        rotation = _rotation(pose["yaw_deg"], pose["pitch_deg"], pose["roll_deg"])
        body = np.array([pose["x"], pose["y"], pose["z"] + BODY_HEIGHT_M])
        return body + rotation @ np.asarray(spec.mount), rotation


def self_shapes(pose):
    """The vehicle as boxes (centre, half sizes, yaw) for the sensors that are not on it."""
    yaw = math.radians(pose["yaw_deg"])
    c, s = math.cos(yaw), math.sin(yaw)
    base = pose["z"]
    return [((pose["x"], pose["y"], base + 1.5), (4.3, .95, 1.0), c, s),
            ((pose["x"] + .4 * c, pose["y"] + .4 * s, base + 2.4), (.85, 5.8, .15), c, s)]


def cast(origins, directions, shapes, pad, extra_boxes=()):
    """Distance along each ray to the first thing it meets, and what that was.

    ``origins`` and ``directions`` are (n, 3); directions are unit. ``shapes`` is a ``ShapeArrays``.
    The deck is a slab top at z = 0 inside ``pad.deck_bounds_m``; outside it the ground lies the deck's
    height below. Returns (distance, id) with id ``SURFACE`` for the deck or ground, ``NOTHING`` (and
    an infinite distance) for a ray that meets nothing.
    """
    o, d = origins, directions
    n = len(o)
    best = np.full(n, INF)
    ident = np.full(n, NOTHING, dtype=np.int32)
    tiny = 1e-9

    def take(t, ids):
        # t: (k, n) candidate distances (inf where none); ids: (k,)
        if t.size == 0:
            return
        k = np.argmin(t, axis=0)
        tk = t[k, np.arange(n)]
        better = tk < best
        best[better] = tk[better]
        ident[better] = ids[k[better]]

    # Boxes turned about z: the ray in each box's own frame, then the slab test.
    centres, halves, cos, sin, ids = [shapes.box_center], [shapes.box_half], [shapes.box_cos], [shapes.box_sin], [shapes.box_id]
    for (centre, half, c, s) in extra_boxes:
        centres.append(np.asarray([centre])); halves.append(np.asarray([half]))
        cos.append(np.asarray([c])); sin.append(np.asarray([s])); ids.append(np.asarray([SELF_ID], dtype=np.int32))
    centre, half = np.concatenate(centres), np.concatenate(halves)
    c, s, box_ids = np.concatenate(cos), np.concatenate(sin), np.concatenate(ids)
    if len(centre):
        px = o[None, :, 0] - centre[:, 0:1]; py = o[None, :, 1] - centre[:, 1:2]; pz = o[None, :, 2] - centre[:, 2:3]
        u = c[:, None] * px + s[:, None] * py; v = -s[:, None] * px + c[:, None] * py
        du = c[:, None] * d[None, :, 0] + s[:, None] * d[None, :, 1]
        dv = -s[:, None] * d[None, :, 0] + c[:, None] * d[None, :, 1]
        dw = np.broadcast_to(d[None, :, 2], du.shape)
        lo, hi = None, None
        for p, dp, h in ((u, du, half[:, 0:1]), (v, dv, half[:, 1:2]), (pz, dw, half[:, 2:3])):
            dp = np.where(np.abs(dp) < tiny, tiny, dp)
            t1, t2 = (-h - p) / dp, (h - p) / dp
            near, far = np.minimum(t1, t2), np.maximum(t1, t2)
            lo = near if lo is None else np.maximum(lo, near)
            hi = far if hi is None else np.minimum(hi, far)
        hit = (hi >= lo) & (lo > 1e-3)
        take(np.where(hit, lo, INF), box_ids)

    # Upright cylinders: the side, then the top.
    if len(shapes.cyl_r):
        px = o[None, :, 0] - shapes.cyl_xy[:, 0:1]; py = o[None, :, 1] - shapes.cyl_xy[:, 1:2]
        dx, dy, dz = d[None, :, 0], d[None, :, 1], d[None, :, 2]
        a = np.maximum(dx * dx + dy * dy, tiny)
        b = 2 * (px * dx + py * dy)
        r = shapes.cyl_r[:, None]
        disc = b * b - 4 * a * (px * px + py * py - r * r)
        root = np.sqrt(np.maximum(disc, 0.))
        side = (-b - root) / (2 * a)
        z = o[None, :, 2] + side * dz
        z0, z1 = shapes.cyl_z[:, 0:1], shapes.cyl_z[:, 1:2]
        side = np.where((disc >= 0) & (side > 1e-3) & (z >= z0) & (z <= z1), side, INF)
        dzs = np.where(np.abs(dz) < tiny, -tiny, dz)
        top = (z1 - o[None, :, 2]) / dzs
        tx, ty = px + top * dx, py + top * dy
        top = np.where((dz < 0) & (top > 1e-3) & (tx * tx + ty * ty <= r * r), top, INF)
        take(np.minimum(side, top), shapes.cyl_id)

    if len(shapes.sph_r):
        oc = o[None, :, :] - shapes.sph_center[:, None, :]
        b = np.einsum("knj,nj->kn", oc, d)
        cc = np.einsum("knj,knj->kn", oc, oc) - shapes.sph_r[:, None] ** 2
        disc = b * b - cc
        t = -b - np.sqrt(np.maximum(disc, 0.))
        take(np.where((disc >= 0) & (t > 1e-3), t, INF), shapes.sph_id)

    # The deck top inside its bounds, the ground below everywhere else.
    x0, x1, y0, y1 = pad.deck_bounds_m
    down = d[:, 2] < -tiny
    dz = np.where(down, d[:, 2], -1.)
    t_deck = (0. - o[:, 2]) / dz
    hx, hy = o[:, 0] + t_deck * d[:, 0], o[:, 1] + t_deck * d[:, 1]
    on_deck = down & (o[:, 2] > 0) & (t_deck > 0) & (hx >= x0) & (hx <= x1) & (hy >= y0) & (hy <= y1)
    t_ground = (-pad.deck_height_m - o[:, 2]) / dz
    surface = np.where(on_deck, t_deck, np.where(down, t_ground, INF))
    better = surface < best
    best[better] = surface[better]
    ident[better] = SURFACE
    return best, ident


@dataclass(frozen=True)
class Conditions:
    """What the weather, the downwash and the equipment do to a sweep."""
    fog: float = 0.          # 0..1: range shrinks to 35% and more returns are lost at 1
    dust: float = .25        # 0..1: downwash dust near the deck (a little is always there)
    rain: float = 0.         # 0..1: returns from drops in the air
    faults: tuple[str, ...] = ()
    latency_s: float = 0.    # extra processing delay on every onboard sensor
    link_lost: bool = False  # the vertiport's data link is down

    def describe(self):
        return {"fog": self.fog, "dust": self.dust, "rain": self.rain, "faults": list(self.faults),
                "latency_s": self.latency_s, "link_lost": self.link_lost}


DUST_HEIGHT_M = 14.


def sweep(rig, scene, pose, t, rng, conditions, pad):
    """Every sensor's returns at time ``t`` with the vehicle at ``pose``: a list of ``SensorSweep``."""
    shapes = scene.shapes(t)
    vehicle = self_shapes(pose)
    sweeps, states = [], []
    fog_range = 1. - .65 * conditions.fog
    for spec in rig.sensors:
        status = "ok"
        if spec.id in conditions.faults:
            status = "fault"
        elif not spec.onboard and conditions.link_lost:
            status = "link_lost"
        latency = (conditions.latency_s if spec.onboard else 0.) + spec.link_latency_s
        if status != "ok":
            states.append((spec, status, latency, 0))
            continue
        origin, rotation = rig.sensor_origin(spec, pose)
        directions = spec.directions @ rotation.T if spec.onboard else spec.directions
        origins = np.broadcast_to(origin, directions.shape)
        distance, ids = cast(origins, directions, shapes, pad, extra_boxes=() if spec.onboard else vehicle)
        near, far = spec.range_m
        far *= fog_range
        keep = (distance >= near) & (distance <= far)
        lost = spec.dropout + .18 * conditions.fog
        keep &= rng.random(len(keep)) >= lost
        if conditions.rain > 0:
            drops = rng.random(len(keep)) < .025 * conditions.rain
            drop_range = rng.uniform(near, min(30., far), len(keep))
            take_drop = drops & (drop_range < np.where(keep, distance, INF))
            distance = np.where(take_drop, drop_range, distance)
            ids = np.where(take_drop, CLUTTER, ids)
            keep |= take_drop
        distance, ids, rays = distance[keep], ids[keep], directions[keep]
        distance = distance + rng.normal(0., 1., len(distance)) * (spec.sigma_m + spec.per_m * distance)
        points = origin[None, :] + rays * distance[:, None]
        if spec.onboard and conditions.dust > 0:
            points, ids = _add_dust(points, ids, pose, rng, conditions.dust, rig, spec)
        sweeps.append(SensorSweep(spec.id, t, t + latency, tuple(origin), points.astype(np.float32),
                                  ids.astype(np.int32)))
        states.append((spec, status, latency, len(points)))
    return sweeps, states


def _add_dust(points, ids, pose, rng, strength, rig, spec):
    height = pose["z"]
    if height >= DUST_HEIGHT_M:
        return points, ids
    share = {"belly": .4, "nose_down": .25, "left": .175, "right": .175}.get(spec.id, 0.)
    count = int(rng.poisson(strength * 260 * share * (1 - height / DUST_HEIGHT_M) ** 1.5))
    if count == 0:
        return points, ids
    radius = rng.uniform(2.5, 11., count)
    angle = rng.uniform(0, 2 * math.pi, count)
    z = rng.uniform(.12, 2.6, count) * (1 - .5 * height / DUST_HEIGHT_M)
    dust = np.stack([pose["x"] + radius * np.cos(angle), pose["y"] + radius * np.sin(angle), z], axis=1)
    return np.concatenate([points, dust]), np.concatenate([ids, np.full(count, CLUTTER, dtype=ids.dtype)])
