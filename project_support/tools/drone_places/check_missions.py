"""Say whether each place's missions can be flown: the camera point, the course's gates and the straight legs
between them against the place's ground and listed buildings.

    python project_support/tools/drone_places/check_missions.py [place id ...]

For every leg it prints the height the leg is flown at and the highest thing within reach of it (ground or roof,
above the pad's level). A leg lower than that plus the margin is marked. Run it after places.spec.json or the
building lists change; the same rule is a test (project_support/tests/web_live/test_drone_places.py).
"""

import json
from math import hypot
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from user_application.drone_mission.flight import DroneFlight  # noqa: E402
from user_application.drone_mission.places import place_file, read_index  # noqa: E402
from user_application.drone_mission.scenarios import contains, distance_to_edge, scenario_catalog  # noqa: E402

FIELDS = ROOT / "data/simulation/drone"
PROFILE = {"id": "camera", "speed_mps": 15, "climb_mps": 4, "descent_mps": 3, "yaw_rate_deg_s": 105,
           "endurance_minutes": 27, "clearance_m": .13, "rotor_span_m": .6}
REACH_M, MARGIN_M = 8., 8.


class Parked:
    def observe(self):
        return {"grounded": True, "north_m": 0., "east_m": 0., "altitude_m": 0., "time_s": 0., "rotors_rpm": [0.] * 4}


def highest(flight, north, east):
    """The highest ground or roof within reach of a point, above the pad's level, and its name."""
    top, name = flight._ground_rise(north, east), "지면"
    for roof, n0, n1, e0, e1 in flight._buildings_near(north - REACH_M, north + REACH_M, east - REACH_M, east + REACH_M):
        if not (n0 - REACH_M <= north <= n1 + REACH_M and e0 - REACH_M <= east <= e1 + REACH_M):
            continue
        if contains(roof["footprint"], north, east) or distance_to_edge(roof["footprint"], north, east) < REACH_M:
            if flight.roof_tops[id(roof)] > top:
                top, name = flight.roof_tops[id(roof)], roof.get("label") or "건물"
    return top, name


def main():
    default, listed = read_index(FIELDS)
    wanted = sys.argv[1:] or [identifier for identifier in listed if identifier != default]
    failures = 0
    for identifier in wanted:
        site = json.loads(place_file(FIELDS, identifier).read_text(encoding="utf-8"))
        scenarios = {item["id"]: item for item in scenario_catalog(site)}
        flight = DroneFlight(Parked(), site, PROFILE, scenarios["free"])
        print(f"{identifier}: range {site['range_m']} m, ceiling {site['ceiling_m']} m, {len(site['buildings'])} buildings")
        point = scenarios["photo"]["waypoints"][0]
        legs = [("photo", {"north_m": 0, "east_m": 0, "altitude_m": point["altitude_m"]}, point)]
        gates = scenarios["course"]["waypoints"]
        start = {"north_m": 0, "east_m": 0, "altitude_m": gates[0]["altitude_m"]}
        legs += [(f"course {k + 1}", a, b) for k, (a, b) in enumerate(zip([start, *gates], gates))]
        for name, a, b in legs:
            length = hypot(b["north_m"] - a["north_m"], b["east_m"] - a["east_m"])
            steps = max(1, int(length / 4))
            worst, what, least = -1e9, "", 1e9
            for k in range(steps + 1):
                t = k / steps
                north, east = a["north_m"] + (b["north_m"] - a["north_m"]) * t, a["east_m"] + (b["east_m"] - a["east_m"]) * t
                height = a["altitude_m"] + (b["altitude_m"] - a["altitude_m"]) * t
                top, label = highest(flight, north, east)
                if height - top < least:
                    least, worst, what = height - top, top, label
            mark = "" if least >= MARGIN_M else "   <-- too low"
            failures += least < MARGIN_M
            print(f"  {name:9} to ({b['north_m']:7.1f}, {b['east_m']:7.1f}) at {b['altitude_m']:4} m: "
                  f"nearest thing {worst:6.1f} m ({what}), clear by {least:6.1f} m{mark}")
    print("legs too low:", failures)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
