"""Prepare an offline CommSim study from local 3D map data or Overture and GEDTM30.

    python -m pip install -r user_application/apps/web_dashboard/requirements.txt
    python -m project_support.tools.import_radio_area --area yeouido
    python -m project_support.tools.import_radio_area --id ulsan_station --name "울산 태화강역" --bbox 129.344 35.534 129.362 35.549

The default workspace is data/workspace. --area all installs every preset area.
Each sources/<area> directory retains the bounded building source and native
public DTM and geoid windows used. Suitable installed local data takes priority.
The remote alternative uses versioned Overture/buildings, transportation, and GEDTM30.
For custom bounds the snapshot is keyed by area id and a hash of the bounds.
The custom catalogue and grids are published together in custom_areas.sqlite.
The web server loads the resulting JSON with the Python standard library.
"""
import argparse
from pathlib import Path

from data.terrain.radio_area import AREAS, validate_custom_area
from user_application.uam_mission.radio_area_import import build


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--area", choices=[*AREAS, "all"])
    selection.add_argument("--bbox", nargs=4, type=float, metavar=("W", "S", "E", "N"))
    parser.add_argument("--id", dest="area_id")
    parser.add_argument("--name")
    parser.add_argument("--workspace", type=Path, default=Path("data/workspace"))
    args = parser.parse_args()
    if args.bbox is not None:
        try:
            validate_custom_area(args.area_id, args.name, args.bbox)
        except ValueError as exc:
            parser.error(str(exc))
    elif args.area_id is not None or args.name is not None:
        parser.error("--id and --name require --bbox")
    for area_id in AREAS if args.area == "all" else [args.area_id or args.area or "yeouido"]:
        area = build(args.workspace, area_id, bounds=args.bbox, name=args.name)
        print(f"{area_id}: {len(area['outlines'])} building polygons; {area['cols']} x {area['rows']} nodes")


if __name__ == "__main__":
    main()
