"""Fetch the buildings along one VehicleTwin test route from Jamsil.

The VehicleTwin flight plans its heights over the buildings under its route (vehicle_twin/route_obstacles.py).
They are the V-World building register (LT_C_BLDGINFO, the layer the route-conflict check of the AAM routes
reads): each footprint with its surveyed height, else its floors at 3.3 m. Only the ones near the route are
kept, in metres north and east of the flight's origin, so a flight needs no network.

    python tools/fetch_vehicle_twin_buildings.py            # writes the shipped file
    python tools/fetch_vehicle_twin_buildings.py --check    # tells what would be fetched

Run it again when the route's vertiports move (VertiSim) or the corridor changes.
"""

import argparse
import asyncio
from datetime import date
import json
from math import hypot
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "platform")]

from communication.external.vworld import VWorldClient, cell_of  # noqa: E402
from solutions.aam.aircraft_analysis.vehicle_twin.route_obstacles import (  # noqa: E402
    BUILDING_FILES, CORRIDOR_M, route_polyline, segment_distance)
from solutions.aam.aircraft_analysis.vehicle_twin.seoul_site import DESTINATION_ID, metres_per_degree, seoul_site  # noqa: E402
from solutions.aam.aircraft_analysis.vehicle_twin.flights import vertiport_files  # noqa: E402


def simplify(points, tolerance):
    """Douglas-Peucker on a closed ring of (north, east); the ring keeps at least four corners."""
    if len(points) <= 4:
        return points
    def reduce(part):
        if len(part) < 3:
            return part
        a, b = part[0], part[-1]
        far, at = -1.0, 0
        for index in range(1, len(part) - 1):
            gap = segment_distance(part[index], a, b)
            if gap > far:
                far, at = gap, index
        if far <= tolerance:
            return [a, b]
        return reduce(part[:at + 1])[:-1] + reduce(part[at:])
    kept = reduce(points)
    return kept if len(kept) >= 4 else points


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="list the cells only")
    parser.add_argument("--destination", choices=BUILDING_FILES, default=DESTINATION_ID)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    output = args.out or BUILDING_FILES[args.destination]
    site = seoul_site(vertiport_files(ROOT, ROOT / "data/workspace"), args.destination)
    origin = site["origin"]
    north_m, east_m = metres_per_degree(origin["latitude"])
    line = route_polyline(site)
    to_degrees = lambda n, e: (origin["longitude"] + e / east_m, origin["latitude"] + n / north_m)
    reach = CORRIDOR_M + 120.0
    cells = set()
    for (n0, e0), (n1, e1) in zip(line, line[1:]):
        steps = max(1, int(hypot(n1 - n0, e1 - e0) / 200))
        for k in range(steps + 1):
            n, e = n0 + (n1 - n0) * k / steps, e0 + (e1 - e0) * k / steps
            for dn in (-reach, 0, reach):
                for de in (-reach, 0, reach):
                    cells.add(cell_of(*to_degrees(n + dn, e + de)))
    print(f"route {len(line)} points, {len(cells)} cells")
    if args.check:
        return
    from server.web_dashboard.credentials import configure_vworld
    env = {}
    configure_vworld(environ=env)
    settings = json.loads((ROOT / "configs/web_dashboard/platform.json").read_text(encoding="utf-8"))
    client = VWorldClient(env["AERODT_VWORLD_API_KEY"], settings.get("vworld_domain") or "localhost")

    async def fetch_all():
        gate = asyncio.Semaphore(3)
        async def one(cell):
            async with gate:
                return cell, await client.buildings(*cell)
        try:
            return dict(await asyncio.gather(*(one(cell) for cell in sorted(cells))))
        finally:
            await client.aclose()

    fetched = asyncio.run(fetch_all())
    seen, kept, truncated = set(), [], []
    for cell, value in sorted(fetched.items()):
        if value.get("truncated"):
            truncated.append(list(cell))
        for building in value["buildings"]:
            key = building["id"] or json.dumps(building["rings"][0]["outer"][:2])
            if key in seen:
                continue
            seen.add(key)
            for ring in building["rings"]:
                local = [((lat - origin["latitude"]) * north_m, (lon - origin["longitude"]) * east_m)
                         for lon, lat in ring["outer"][:-1]]
                if len(local) < 3:
                    continue
                near = min(segment_distance(p, a, b) for p in local for a, b in zip(line, line[1:]))
                if near > CORRIDOR_M:
                    continue
                local = simplify(local, 0.5)
                kept.append([building["height_m"], building["name"],
                             [round(v, 1) for point in local for v in point]])
    kept.sort(key=lambda item: -item[0])
    document = dict(
        source="V-World LT_C_BLDGINFO (공간정보 오픈플랫폼 건물정보)", fetched=date.today().isoformat(),
        note="Height: surveyed height, else floors x 3.3 m (vworld.building_height). Footprints in metres north, east of the origin.",
        origin=dict(latitude=origin["latitude"], longitude=origin["longitude"]),
        route=dict(origin=site["route"]["origin"], destination=site["route"]["destination"],
                   line=[[round(n, 1), round(e, 1)] for n, e in line]),
        corridor_m=CORRIDOR_M, cells=len(cells), truncated_cells=truncated,
        columns=["height_m", "name", "ring_north_east"], buildings=kept)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    tall = sum(1 for item in kept if item[0] >= 50)
    print(f"{len(kept)} buildings kept ({tall} at 50 m or more, tallest {kept[0][0] if kept else 0} m), "
          f"{len(truncated)} truncated cells -> {output}")


if __name__ == "__main__":
    main()
