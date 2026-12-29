"""Plan the representative day that the live monitoring replays, one region at a time.

    python tools/plan_aam_watch.py seoul seoul.json
    python tools/record_aam_region.py seoul RUNS --plan seoul.json     (the same for ulsan)
    python tools/build_aam_watch.py RUNS/seoul --ulsan RUNS/ulsan      (publishes it)

It is the day that the multi-flight setup would plan over every vertiport of the region, but for the aircraft. There
they are an even show of what can be flown. The monitoring shows an operator's fleet, and the KP-2A carries it: of every
16 aircraft one seats two, nine seat four and six seat six. Two of three four-seaters are KP-2As in Seoul, and more in
Ulsan, where few other types fit on the decks.
"""
import argparse
import itertools
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))

from data.settings.operating_profile_settings import OperatingProfileSettings
from data.simulation.storage_layout import operator_workspace
from data.terrain.local_dem import LocalDem
from models import demand_ratios, flight_schedule, route_network
from models.operations_buildings import OperationsBuildings
from models.vertiport_layout import generate_layout, validate_definition
from solutions.aam.integrated_operations.mission import plan_generation
from solutions.aam.integrated_operations.mission.integrated_operations_plan import EXISTING_REGIONS
from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation
from solutions.aam.integrated_operations.mission.turnaround_planning import PlanningSurvey
from tools.record_aam_region import day_rules

KP2A = ("kp2a", "kp2a_skid")
# Two hours longer than the multi-flight setup proposes: who opens the monitoring late in the evening sees flights too.
OPERATING = {"start": "06:30", "end": "23:30"}
# The people who ask for a flight between those times, by the hour as people in Seoul travel. They make as many flights as
# the day of 2026-12-29 had (1,875 in Seoul, 1,069 in Ulsan), three quarters of what the decks can take: somebody stands on
# every deck and aircraft are in the air at any minute, and who has to wait still arrives in time and with charge to spare.
# A share of the capacity (`capacity_pct`) fills every hour from its start, and nobody leaves in its last minutes.
ASKING = {"seoul": 5_000, "ulsan": 6_000}


def cabins(start, count):
    """How many aircraft of each size stand on a vertiport that holds the aircraft `start` to `start + count` of the
    region: 1, 9 and 6 of every 16, the remainder carried from one vertiport to the next."""
    def first(n):
        two = (n + 8) // 16
        four = int((n - two) * 3 / 5 + .5)
        return two, four, n - two - four
    before, after = first(start), first(start + count)
    return dict(zip(("seat2", "seat4", "seat6"), (b - a for a, b in zip(before, after))))


def with_kp2a_in_front(inventory):
    """The fleet as assigned by the program, with a third of the four-seaters that are no KP-2A replaced by it as well.
    In Seoul the program makes every second four-seater a KP-2A. It is the smallest of them and fits wherever they stand."""
    others = itertools.count()
    return [dict(row, asset_id="kp2a") if row["seats"] == 4 and row["asset_id"] not in KP2A and next(others) % 3 == 0
            else row for row in inventory]


def facilities(workspace, region):
    def load(name):
        return json.loads((workspace / "simulation" / name).read_text(encoding="utf-8"))

    ports = []
    for record in load("vertiports.json")["vertiports"]:
        if (record.get("group") or "").startswith(EXISTING_REGIONS[region][1]):
            definition = validate_definition(record)
            ports.append(dict(definition, layout=generate_layout(definition)))
    routes = load("routes.json")
    network = route_network.network(routes["nodes"], routes["links"], ports)
    joined = {end for link in network["links"] for end in (link["from"], link["to"])}
    return [p for p in ports if any(f"fato:{p['id']}:{pad['id']}" in joined for pad in p["layout"]["fatos"])], network


def request(ports, *, people, seed):
    ids = [p["id"] for p in ports]
    share = demand_ratios.shares({r["vertiport"]: dict(r) for r in demand_ratios.defaults_for(ports)}, ids)
    departures, arrivals = (dict(share[way]) for way in ("departure", "arrival"))
    fleet, placed = [], 0
    for port in ports:
        stands = len(port["layout"]["gates"])
        count = max(1, stands - 1)  # one stand left open for who arrives
        fleet.append(dict(vertiport=port["id"], aircraft_by_class=cabins(placed, count)))
        placed += count
    weights = [dict(vertiport=i, departure_share=round(departures[i] / sum(departures.values()), 6),
                    arrival_share=round(arrivals[i] / sum(arrivals.values()), 6)) for i in ids]
    demand = dict(mode="window", window_trips=people, od_timing="proportional", objective="max_flights",
                  distribution=dict(vertiports=weights))
    return dict(version=1, demand_release="spread", vertiports=ids, demand=demand, operating=OPERATING,
                pairs=[{"from": a, "to": b} for a, b in itertools.combinations(ids, 2)],
                seed=dict(mode="fixed", value=seed), fleet_policy="aam_mix", fleet=fleet)


def plan(workspace, region, *, people=None, seed=42):
    ports, network = facilities(workspace, region)
    settings = json.loads((ROOT / "configs/web_dashboard/platform.json").read_text(encoding="utf-8"))
    try:
        local = LocalDem(Path(settings.get("local_dem_directory") or workspace / "terrain/user_dem"))
    except (OSError, ValueError, KeyError, TypeError):
        local = None
    elevation = OperationsElevation(local, LocalDem(ROOT / settings["bare_earth_dem_directory"]))
    profile = OperatingProfileSettings(workspace / "simulation/operating_profile.json").read()
    pilot = day_rules()["pilot"]

    def survey(rows):
        buildings = OperationsBuildings(ROOT / "data/simulation/operations_buildings.zip", rows)
        return PlanningSurvey(rows, elevation, buildings, pilot, profile)

    asked = request(ports, people=people or ASKING[region], seed=seed)
    validated = plan_generation.validate_request(asked)
    layouts = {p["id"]: p["layout"] for p in ports}
    stands = {port: [gate["id"] for gate in layout["gates"]] for port, layout in layouts.items()}
    fleet = with_kp2a_in_front(plan_generation._fleet_rows(validated, stands, layouts))
    built = plan_generation.generate(validated, vertiports=lambda: ports, network=lambda: network, profile=profile,
                                     fleet_override=fleet, survey_factory=survey)
    schedule = flight_schedule.read_schedule(built["csv"], vertiports=ports)
    if schedule["problems"] or not schedule["flights"]:
        raise ValueError(f"No day to fly: {schedule['problems'][:3]}")
    return dict(request=asked, summary=built["summary"], notes=built["notes"], schedule=schedule,
                scenario_vertiports=ports, scenario_network=network)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("region", choices=EXISTING_REGIONS)
    parser.add_argument("output", type=Path)
    parser.add_argument("--workspace", type=Path)
    parser.add_argument("--people", type=int, help="who ask for a flight that day (default: as published)")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args(argv)
    made = plan(args.workspace or operator_workspace(ROOT), args.region, people=args.people, seed=args.seed)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(made, ensure_ascii=False), encoding="utf-8")
    flights = made["schedule"]["flights"]
    kinds = Counter(f["asset_id"] for f in flights)
    tails = Counter({f["aircraft_id"]: f["asset_id"] for f in flights}.values())
    print(args.region, len(flights), "flights", len(made["schedule"]["aircraft"]), "aircraft")
    # They stand where no other vertiport is within their reach, and the day goes without them.
    for port, count in made["summary"].get("range_limited_aircraft", {}).items():
        print(f"  {port}: {count} aircraft without a flight, too far from the others")
    for asset, count in kinds.most_common():
        print(f"  {asset:26}{count:5} flights {100 * count / len(flights):3.0f} %{tails[asset]:4} aircraft")


if __name__ == "__main__":
    main()
