"""One approved revision supplies the lab, aircraft selectors, gallery and flight adapters."""
from contextvars import ContextVar
from functools import lru_cache
from hashlib import blake2s
from math import radians, sqrt, tan
from threading import BoundedSemaphore
import re

from models.packages.electric_lab.design import VISUAL_PARTS, design, family, geometry, presets, report
from models.electric_components import cockpit_record
from models.electric_visual import Shape
from foundation.native import load
from solutions.aam.aircraft_design import desain
from . import trials, tuning, step_response, pilot_check
from .aerodynamics import LatticeShelf, settings_of, shape_key
from .controller_server import ControllerServer

# Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/hand_flown_design.hpp.
_by_hand = load("hand_flown_design")

# What a hand on the stick may bank an own design to on its way back from the wing. Every drawn wing keeps its height in such a
# turn, with the formulas and with AVL. Without an end to it the whole stick asked for a turn no wing can carry, and they fell.
WING_BANK_DEG = 20.
FLIGHTS_SHOWN = 60  # of one shape, in the list of a design


def on_the_wing(flown):
    """How a hand flies it on its wing: by the guidance of the air taxis of the room. Nothing for a design without a wing."""
    hand = _by_hand.hand_cruise(flown)
    return dict(hand_cruise=hand, cruise_speed_mps=hand["usual_mps"], wing_bank_deg=WING_BANK_DEG) if hand else {}


def parts(r):
    motors = r["geometry"]["motors"]
    spin = [dict(node=f"Rotor_{i}", axis="y", turn=p["spin"]) for i,p in enumerate(motors)]
    # AAM and Cinema measure from the upright lift position. +X is forward.
    tilt = [dict(name=f"Tilt_{i}", axis="z", sign=-1)
            for i,p in enumerate(motors) if p["tilt"]]
    return dict(propellers=spin, tilt=dict(axis="z", sign=-1, frame="parent", nodes=tilt) if tilt else None)


def describe(item, flown):
    """`flown` is the design as it flies, with AVL's values when they are there."""
    key = item["id"]
    d = item["design"]
    r = report(flown)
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


def cockpit(d):
    """`cockpit` for the rows of the shelves. An aircraft without seats has none, and no view from a seat."""
    record = cockpit_record(d, geometry(d))
    return dict(cockpit=record) if record else {}


def reference(model):
    return dict(id=model["id"], name=model["name"], engine="electric_6dof",
                label="Flight Lab, 6-DOF", rotor_count=len(model["propellers"]),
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
        self.lattices = LatticeShelf(records)
        self.controllers = ControllerServer(self)

    def catalog(self):
        return dict(schema_version=1, shared=self.owner.get()==blake2s(b"developer:shared",digest_size=16).hexdigest(),
                    directional_wind=True, visual_parts=VISUAL_PARTS, layouts=family()["layouts"], limits=family()["limits"],
                    presets=presets(), cases=list(trials.CASES), tuning_cases=list(tuning.SCENES), desain=bool(desain.installation()),
                    can_save=bool(self.owner.get()), designs=self.listing())

    def listing(self):
        items = self.records.current(self.owner.get())
        self.lattices.rows([x["design"] for x in items])  # all at once
        return [describe(x, self.flown(x["design"])) for x in items]

    def flown(self, d):
        return self.lattices.flown(d)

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
            return describe(self.records.save(owner, d, ident), self.flown(d))
        if action in ("preview", "portrait"):
            with self.images:
                shape = Shape(d)
                return shape.glb() if action == "preview" else shape.thumbnail()
        if action in ("examine", "model"):
            reason = self.lattices.look(d) if action == "model" else None
            return dict(trials.examine(self.flown(d), options),
                        model=self.lattices.lay_open(d, trials.conditions(options), reason))
        if action in ("avl","optimize"):
            return desain.analyze(d, trials.conditions(options), action == "optimize", progress)
        if action == "suggest":
            return trials.recommend(d, options)
        if action == "response":
            # What the controller of this design does now, before anything is searched for.
            flown = self.flown(d)
            scenes = [tuning.measure(trials.trial(flown, dict(options, case=scene, motor=1), targets=True), flown["cruise_mps"])
                      for scene in tuning.SCENES]
            return dict(scenes=scenes, response=step_response.of_scenes(scenes))
        if action not in ("trial","tune"):
            raise LookupError
        if not self.jobs.acquire(blocking=False):
            raise BlockingIOError("다른 시험이 진행 중입니다. 잠시 후 다시 시도하세요.")
        try:
            flown, model = self.flown(d), self.lattices.model(d)
            if action == "tune":
                study = trials.auto_tune(flown, options, progress)
                return dict(study, response=step_response.of_study(study), model=model)
            out = dict(trials.trial(flown, options), model=model)
            if ident and current["design"] == d:
                subset = {k: options[k] for k in ("height","motor","temp","elevation","wind",
                                                   "wind_speed_mps","wind_azimuth_deg","wind_elevation_deg")
                          if k in options and type(options[k]) in (int,float)}
                self.records.record(owner, ident, dict(case=out["case"], options=subset, result=out["result"], model=model))
                out["recorded"] = True
            return out
        finally:
            self.jobs.release()

    def tests(self, key):
        """The flights of this shape in all its revisions. `current`: with the model and the settings it has now."""
        d = self.get(key)["design"]
        shape, now = shape_key(d), (self.lattices.model(d), settings_of(d))
        rows = []
        for row in self.records.tests(self.owner.get(), key):
            tested = row.pop("design")
            if shape_key(tested) != shape:
                continue
            row.setdefault("model", dict(source="formula", stamp=None))
            rows.append(dict(row, current=(row["model"], settings_of(tested)) == now))
            if len(rows) == FLIGHTS_SHOWN:
                break
        return rows

    def archive(self, key):
        self.get(key)
        self.records.archive(self.owner.get(), key)

    def drone_models(self, site):
        for m in self.listing():
            if not m["ready"]:
                continue
            d = m["design"]
            flown = self.flown(d)
            r = report(flown)
            g = r["geometry"]
            yield dict(id=m["id"], name=d["name"], name_en=d["name"], purpose="내 설계, 전기 6자유도",
                       purpose_en="My design, electric 6-DOF", electric_design=True,
                       **pilot_check.limits(flown, g["wing"]), **on_the_wing(flown),
                       camera_hfov_deg=78., color=d["accent"],
                       endurance_minutes=round(r["hover_min"],1), front_tilt_default_deg=90., dynamics=reference(m),
                       mass_kg=d["mtow_kg"], clearance_m=g["clearance_m"], span_m=g["extent_m"],
                       collision_radius_m=g["extent_m"]/2, model_url=m["model_url"],
                       preview_url=m["preview_url"], gimbal_node=None,
                       model_yaw_offset_deg=-90,   # the nose of these models is +X, as with the air taxis of the room
                       camera_offset_m=[.51*d["length_m"], -.19*g["height_m"]],
                       heading_deg=site.get("heading_deg",0.),
                       propellers=[dict(p, axis=[0,1,0]) for p in m["propellers"]],
                       # DroneSim's readout starts horizontal, its axes are numeric vectors.
                       tilt=dict(axis=[0,0,1], offset_deg=-90,
                                 nodes=[p["name"] for p in m["tilt"]["nodes"]]) if m["tilt"] else None,
                       **cockpit(d))

    def drone(self, key, heading, wind):
        d = self.flown(self.get(key)["design"])
        if not report(d)["ready"]:
            raise ValueError("설계 조건 미충족, 설계에서 확인 필요")
        return _by_hand.HandFlownDesign(d, heading_deg=heading, wind_ned_mps=tuple(map(float, wind)))

    @staticmethod
    def estimate_plan(plan, spec):
        from .route import estimate
        estimate(plan, spec)

    def aam_models(self):
        return [dict(id=m["id"], name=m["name"], name_en=m["name"], electric_design=True,
                     passenger_capacity=m["design"]["seats"], flight_model=reference(m), dynamics_asset_id=m["id"],
                     model_url=m["model_url"], preview_url=m["preview_url"], propellers=m["propellers"],
                     tilt=m["tilt"], extent_m=m["extent_m"], clearance_m=m["clearance_m"],
                     label_bounds=label_bounds(m["design"]), **cockpit(m["design"]))
                for m in self.listing() if m["ready"]]
