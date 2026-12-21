"""One approved revision supplies the lab, aircraft selectors, gallery and flight adapters."""
from contextvars import ContextVar
from functools import lru_cache
from hashlib import blake2s
from math import radians, sqrt, tan
from threading import BoundedSemaphore
import re

from digital_twin.model_library.packages.electric_lab.design import VISUAL_PARTS, design, family, presets, report
from digital_twin.model_library.electric_visual import Shape
from digital_twin.runtime.electric_lab.motion import ElectricFlight
from . import trials, desain, tuning, pilot_check
from .controller_server import ControllerServer


def parts(r):
    motors = r["geometry"]["motors"]
    spin = [dict(node=f"Rotor_{i}", axis="y", turn=p["spin"]) for i,p in enumerate(motors)]
    # AAM and Cinema measure from the upright lift position. +X is forward.
    tilt = [dict(name=f"Tilt_{i}", axis="z", sign=-1)
            for i,p in enumerate(motors) if p["tilt"]]
    return dict(propellers=spin, tilt=dict(axis="z", sign=-1, frame="parent", nodes=tilt) if tilt else None)


def describe(item):
    key = item["id"]
    d = item["design"]
    r = report(d)
    g = r["geometry"]
    prefix = f"/api/v1/flight-lab/models/{key}"
    return dict(item, name=d["name"], ready=r["ready"], warnings=r["warnings"],
                preview_url=prefix+".png", model_url=prefix+".glb", extent_m=g["extent_m"],
                clearance_m=g["clearance_m"], **parts(r))


def label_bounds(d):
    """Sparse support points in Cesium's +X forward, +Y port, +Z up model frame."""
    g = report(d)["geometry"]
    length, span, height = d["length_m"], d["span_m"], g["height_m"]
    profile = []
    def point(x, y, z):
        profile.append(dict(x=x, y=y, z=z))
    point(.5*length, 0., .12*height)
    point(-.5*length, 0., .23*height)
    point(0., 0., .54*height)
    point(0., 0., -g["clearance_m"])
    if g["wing"]:
        fin = sqrt(d["area_m2"]*d["fin_ratio"]*1.5)
        point(-.32*length-fin*tan(radians(24.)), 0., .15*height+fin)
        for side in (-1, 1):
            point(g["wing_x_m"]-.5*span*tan(radians(d["sweep_deg"])), side*.5*span,
                  g["wing_z_m"]+.5*span*tan(radians(d["dihedral_deg"])))
    for m in g["motors"]:
        radius = .5*d["diameter_m"]
        point(m["x"], -m["y"], m["z"]+radius*(1. if m["tilt"] or m["pusher"] else .22))
        point(m["x"], -m["y"]+(radius if m["y"]<0 else -radius), m["z"])
    return dict(centre=dict(x=0.,y=0.,z=0.),profile=profile)


def reference(model):
    return dict(id=model["id"], name=model["name"], engine="electric_6dof",
                label="Flight Lab · 6-DOF", rotor_count=len(model["propellers"]),
                tilt_count=len((model["tilt"] or {}).get("nodes", [])),
                airframe=model["design"]["airframe"], revision=model["revision"])


@lru_cache(maxsize=10)
def _thumbnail(preset):
    for p in presets():
        if p["id"] == preset:
            return Shape(p["design"]).thumbnail()
    raise LookupError


@lru_cache(maxsize=24)
def _saved_thumbnail(fields):
    """Only immutable saved designs enter the cache. Temporary editor inputs never displace them."""
    return Shape(dict(fields)).thumbnail()


class Hangar:
    def __init__(self, records):
        self.records = records
        self.owner = ContextVar("flight_lab_shelf", default="")
        self.jobs = BoundedSemaphore(2)
        self.images = BoundedSemaphore(5)
        self.controllers = ControllerServer(self)

    def catalog(self):
        return dict(schema_version=1, shared=self.owner.get()==blake2s(b"developer:shared",digest_size=16).hexdigest(),
                    directional_wind=True, visual_parts=VISUAL_PARTS, layouts=family()["layouts"], limits=family()["limits"],
                    presets=presets(), cases=list(trials.CASES), tuning_cases=list(tuning.SCENES), desain=bool(desain.installation()),
                    can_save=bool(self.owner.get()), designs=self.listing())

    def listing(self):
        return [describe(x) for x in self.records.current(self.owner.get())]

    def get(self, key):
        if not isinstance(key, str) or not re.fullmatch("lab_[0-9a-f]{24}", key):
            raise LookupError
        return self.records.read(self.owner.get(), key)

    def image(self, key, suffix):
        # Check the current owner even if the exact same asset has been served before.
        with self.images:
            if suffix == "preset":
                return _thumbnail(key)
            d = self.get(key)["design"]
            if suffix == "glb":
                return Shape(d).glb()
            return _saved_thumbnail(tuple(sorted(d.items())))

    def compute(self, action, body, progress=None):
        d = design(body.get("design"))
        options = body.get("options", {})
        if not isinstance(options, dict):
            raise ValueError("시험 조건을 확인하세요.")
        owner = self.owner.get()
        ident = body.get("id")
        if ident is not None:
            current = self.get(ident)
        if action == "save":
            return describe(self.records.save(owner, d, ident))
        if action in ("preview", "portrait"):
            with self.images:
                shape = Shape(d)
                return shape.glb() if action == "preview" else shape.thumbnail()
        if action == "examine":
            return trials.examine(d, options)
        if action in ("avl","optimize"):
            return desain.analyze(d, trials.conditions(options), action == "optimize", progress)
        if action == "suggest":
            return trials.recommend(d, options)
        if action not in ("trial","tune"):
            raise LookupError
        if not self.jobs.acquire(blocking=False):
            raise BlockingIOError("다른 시험이 진행 중입니다. 잠시 후 다시 시도하세요.")
        try:
            if action == "tune":
                return trials.auto_tune(d, options, progress)
            out = trials.trial(d, options)
            if ident and current["design"] == d:
                subset = {k: options[k] for k in ("height","motor","temp","elevation","wind",
                                                   "wind_speed_mps","wind_azimuth_deg","wind_elevation_deg")
                          if k in options and type(options[k]) in (int,float)}
                self.records.record(owner, ident, dict(case=out["case"], options=subset, result=out["result"]))
                out["recorded"] = True
            return out
        finally:
            self.jobs.release()

    def tests(self, key):
        return self.records.tests(self.owner.get(), key)

    def archive(self, key):
        self.get(key)
        self.records.archive(self.owner.get(), key)

    def drone_models(self, site):
        for m in self.listing():
            if not m["ready"]:
                continue
            d = m["design"]
            r = report(d)
            g = r["geometry"]
            yield dict(id=m["id"], name=d["name"], name_en=d["name"], purpose="내 설계 · 전기 6자유도",
                       purpose_en="My design · Electric 6-DOF", electric_design=True,
                       **pilot_check.limits(d,g["wing"]), camera_hfov_deg=78., color=d["accent"],
                       endurance_minutes=round(r["hover_min"],1), front_tilt_default_deg=90., dynamics=reference(m),
                       mass_kg=d["mtow_kg"], clearance_m=g["clearance_m"], span_m=g["extent_m"],
                       collision_radius_m=g["extent_m"]/2, model_url=m["model_url"],
                       preview_url=m["preview_url"], gimbal_node=None,
                       camera_offset_m=[.51*d["length_m"], -.19*g["height_m"]],
                       heading_deg=site.get("heading_deg",0.),
                       propellers=[dict(p, axis=[0,1,0]) for p in m["propellers"]],
                       # DroneSim's readout starts horizontal, its axes are numeric vectors.
                       tilt=dict(axis=[0,0,1], offset_deg=-90,
                                 nodes=[p["name"] for p in m["tilt"]["nodes"]]) if m["tilt"] else None)

    def drone(self, key, heading, wind):
        d = self.get(key)["design"]
        if not report(d)["ready"]:
            raise ValueError("시험실에서 설계 조건을 확인하세요.")
        return ElectricFlight(d, heading_deg=heading, wind_ned_mps=wind)

    @staticmethod
    def estimate_plan(plan, spec):
        from .route import estimate
        estimate(plan, spec)

    def aam_models(self):
        return [dict(id=m["id"], name=m["name"], name_en=m["name"], electric_design=True,
                     passenger_capacity=m["design"]["seats"], flight_model=reference(m), dynamics_asset_id=m["id"],
                     model_url=m["model_url"], preview_url=m["preview_url"], propellers=m["propellers"],
                     tilt=m["tilt"], extent_m=m["extent_m"], clearance_m=m["clearance_m"],
                     label_bounds=label_bounds(m["design"]))
                for m in self.listing() if m["ready"]]
