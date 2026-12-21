"""Fly the lakeside course natively and write what its cameras are shown at each exposure."""
import argparse
import json
import math
from pathlib import Path
import random

from communication.python.drone_runtime import DroneRuntime, load_profiles
from digital_twin.simulation.campus_street_traffic import CampusAirTraffic, CampusStreetTraffic
from user_application.drone_mission.campus_observation import CampusObservationFlight, campus_courses, launch_site
from user_application.drone_mission.catalog import read_catalog, select_flight

ROOT = Path(__file__).resolve().parents[2]
FIELDS = ROOT / "data/simulation/drone"
ASSETS = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian"
POSE = ("north_m", "east_m", "altitude_m", "heading_deg", "pitch_deg", "roll_deg", "time_s")
TRAFFIC = ("crossing", "parking_pass", "calm")
STEP_S = .04
# Camera positions held out of training, in metres along the road from the launch point towards its south-west
# turn (negative towards the north-east turn). The first of each pair is the section the earlier captures held out.
HELD_OUT = {"val": ((49.8, 64.5), (-36., -26.)), "test": ((73.3, 93.8), (-66., -50.))}
TRAIN = ((-math.inf, -71.), (-45., -41.), (-21., 42.5), (102.6, math.inf))
# Lens axes relative to the nose: up, down, left, right, front, rear.
LENS_BEARING_DEG = (0, 0, -90, 90, 0, 180)


def lakeside_course(level="standard"):
    site, courses = campus_courses(FIELDS)
    return site, courses["campus_lakeside"].at_observation_level(level)


def lakeside_traffic(mode):
    """The road users of one traffic setting of the reality view, as the flight server builds them."""
    if mode not in TRAFFIC:
        raise ValueError("Unknown lakeside traffic setting")
    site, course = lakeside_course()
    aircraft = CampusAirTraffic(course.points, course.chainage, lakeside=True)
    return CampusStreetTraffic(site, course.launch_ne_m, aircraft, crossings=mode != "calm", lakeside=True,
                               parking_pass=mode == "parking_pass")


def road_chain(course):
    """Metres along the road for a launch-local position, measured from the launch point to the far turn."""
    far = max(course.points, key=lambda point: math.hypot(*point))
    bearing = math.atan2(far[1], far[0])
    return lambda north, east: north * math.cos(bearing) + east * math.sin(bearing)


def split_of(chain_m):
    for split, bands in HELD_OUT.items():
        if any(a < chain_m < b for a, b in bands):
            return split
    return "train" if any(a < chain_m < b for a, b in TRAIN) else None


def fly(level, laps):
    """Every native state of an automatic flight, from takeoff to the end of the last lap."""
    site, course = lakeside_course(level)
    local = launch_site(site, course)
    catalog = read_catalog(FIELDS / "konkuk_campus.json", load_profiles(), ASSETS)
    model, scenario, mode = select_flight(catalog, {"model": "camera", "scenario": "free", "mode": "normal"})
    origin = local["origin"]
    native = DroneRuntime("camera", heading_deg=course.heading_deg, wind_ned_mps=(0., 0., 0.),
                          home=(origin["latitude"], origin["longitude"], origin["orthometric_height_m"]))
    flight = CampusObservationFlight(native, local, model, scenario, mode=mode, course=course)
    try:
        flight.action("takeoff")
        for _ in range(int(600 * laps / STEP_S)):
            state = flight.step(STEP_S)
            if state["obstacle"]:
                raise RuntimeError("The native flight met an obstacle")
            if state["urban_course"]["lap"] > laps:
                return
            yield state
        raise RuntimeError("The native flight did not finish its laps")
    finally:
        flight.close()


def near(actors, pose, reach_m):
    return [a for a in actors if math.hypot(a["north_m"] - pose["north_m"], a["east_m"] - pose["east_m"]) < reach_m]


def exposures(level, traffic, laps, every=2, reach_m=110., first_lap=1):
    """One row per camera exposure of a flight: the pose, the motion and every road user within reach."""
    actors = lakeside_traffic(traffic)
    for step, state in enumerate(fly(level, laps)):
        route = state["urban_course"]
        if step % every or route["lap"] < first_lap:
            continue
        pose = {name: state[name] for name in POSE}
        yield dict(t=state["time_s"], p=route["progress_m"], lap=route["lap"], phase=state["phase"],
                   motion=[state["north_mps"], state["east_mps"], state["climb_mps"]],
                   exposure=dict(pose, urban_actors=near(actors.sample(state["time_s"]), pose, reach_m)))


def training_views(count, start=0, seed=731953, reach_m=110., heights=None):
    """Camera exposures for training: flight attitudes on the flown line and freer views along the whole road.

    Each row names its split by where the camera is, the lighting, the traffic setting and the lenses to keep.
    Traffic is sampled at a time of its own, at least a minute from the flight time of the pose.
    `heights` (low, high) puts every camera at a height drawn evenly from that band instead of the flown and
    street heights (3.9 to 17 m): the views the server answers with its high-altitude graph (27 m and up).
    """
    site, course = lakeside_course()
    chain = road_chain(course)
    flown = {level: [{name: state[name] for name in POSE} for state in fly(level, 1) if state["phase"] == "flying"]
             for level in ("low", "standard")}
    traffic = {mode: lakeside_traffic(mode) for mode in TRAFFIC}
    lightings = ("day", "overcast", "dusk", "day", "day", "overcast")
    rare = ("bird", "drone", "bicycle", "scooter", "child")
    for i in range(start, start + count):
        rng = random.Random(seed + i)
        mode = rng.choices(TRAFFIC, weights=(.65, .2, .15))[0]
        flight = rng.random() < .55
        for _ in range(64):
            if flight:
                pose = dict(rng.choice(flown[rng.choices(("low", "standard"), weights=(.65, .35))[0]]))
                bearing = math.radians(pose["heading_deg"])
                side = rng.uniform(-1.2, 1.2)
                pose["north_m"] -= side * math.sin(bearing)
                pose["east_m"] += side * math.cos(bearing)
                pose["altitude_m"] += rng.uniform(-.8, .8)
                pose["heading_deg"] = (pose["heading_deg"] + rng.uniform(-4, 4)) % 360
                pose["pitch_deg"] += rng.uniform(-2, 2)
                pose["roll_deg"] += rng.uniform(-2, 2)
                flown_s = pose["time_s"]
            else:
                s = rng.uniform(0, course.chainage[-1])
                k = max(j for j, mark in enumerate(course.chainage[:-1]) if mark <= s)
                (n0, e0), (n1, e1) = course.points[k:k + 2]
                f = (s - course.chainage[k]) / (course.chainage[k + 1] - course.chainage[k])
                bearing = math.atan2(e1 - e0, n1 - n0)
                side = rng.uniform(-9, 9)
                height = rng.uniform(*rng.choices(((3.9, 6.3), (6.3, 10.3), (10.3, 17.)), weights=(.3, .5, .2))[0])
                pose = dict(north_m=n0 + f * (n1 - n0) - side * math.sin(bearing),
                            east_m=e0 + f * (e1 - e0) + side * math.cos(bearing), altitude_m=height,
                            heading_deg=(math.degrees(bearing) + rng.choice((0, 180)) + rng.uniform(-55, 55)) % 360,
                            pitch_deg=rng.uniform(-14, 12), roll_deg=rng.uniform(-14, 14))
                flown_s = None
            if heights:
                pose["altitude_m"] = rng.uniform(*heights)
            split = split_of(chain(pose["north_m"], pose["east_m"]))
            if split:
                break
        else:
            raise RuntimeError("No camera position outside the buffers between splits")
        time_s = rng.uniform(1, 900)
        while flown_s is not None and abs(time_s - flown_s) < 60:
            time_s = rng.uniform(1, 900)
        pose["time_s"] = time_s
        actors = near(traffic[mode].sample(time_s), pose, reach_m)
        lenses = list(range(6))
        if not flight:
            lenses = rng.sample(lenses, 3)
            wanted = [a for a in actors if a["kind"] in rare
                      and 4 < math.hypot(a["north_m"] - pose["north_m"], a["east_m"] - pose["east_m"]) < 40]
            if wanted and rng.random() < .6:
                # Turn one side lens towards a rarer road user without moving the camera out of its split.
                target, lens = rng.choice(wanted), rng.choice((2, 3, 4, 5))
                to = math.degrees(math.atan2(target["east_m"] - pose["east_m"], target["north_m"] - pose["north_m"]))
                pose["heading_deg"] = (to - LENS_BEARING_DEG[lens] + rng.uniform(-30, 30)) % 360
                if lens not in lenses:
                    lenses[0] = lens
        yield dict(index=i, split=split, lighting=lightings[i % len(lightings)], traffic=mode,
                   source="flight" if flight else "free", lenses=sorted(lenses),
                   exposure=dict(pose, urban_actors=actors))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--level", choices=("low", "standard"), default="low")
    parser.add_argument("--traffic", choices=TRAFFIC, default="crossing")
    parser.add_argument("--laps", type=int, default=1)
    parser.add_argument("--first-lap", type=int, default=1, help="Leave out the laps before this one.")
    parser.add_argument("--every", type=int, default=2, help="Simulation steps of 0.04 s between exposures.")
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with args.output.open("w", encoding="utf8") as out:
        for count, row in enumerate(exposures(args.level, args.traffic, args.laps, args.every,
                                              first_lap=args.first_lap), 1):
            out.write(json.dumps(dict(frame=count, level=args.level, traffic=args.traffic, **row),
                                 separators=(",", ":")) + "\n")
    print(count, "exposures", flush=True)
