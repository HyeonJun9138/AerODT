"""Compile offline building maxima for the active dashboard's routes and vertiports.

Uses the dashboard's configured VWorld relay and caches only compiled tiles in the
workspace. Rerun after moving a corridor or deck. Truncated/unavailable tiles
are absent from the archive and remain unknown at runtime.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date
import gzip
import hashlib
import json
import math
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile

import numpy as np
from affine import Affine
from rasterio.features import rasterize

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from communication.external.vworld import cell_covered
from models.operations_buildings import TILE_SIZE, deck_rings
from models.route_conflicts import overlaps_cleared


def nearby(x, y, reach):
    dy = reach / 111320
    dx = dy / math.cos(math.radians(y))
    return {(col, row)
            for col in range(math.floor((x - dx)*100), math.floor((x + dx)*100) + 1)
            for row in range(math.floor((y - dy)*100), math.floor((y + dy)*100) + 1)
            if cell_covered(col, row)}


def areas(ports, network):
    terminals, routes = set(), set()
    for port in ports:
        terminals.update(nearby(port["longitude"], port["latitude"], 2400))
    nodes = {node["id"]: node for node in [*network["nodes"], *network["fatos"]]}
    for link in network["links"]:
        a, b = nodes.get(link["from"]), nodes.get(link["to"])
        if not a or not b:
            continue
        x, y = a["longitude"], a["latitude"]
        dx, dy = b["longitude"]-x, b["latitude"]-y
        steps = max(1, math.ceil(math.hypot(dx*111320*math.cos(math.radians(y)), dy*111320)/250))
        for i in range(steps+1):
            routes.update(nearby(x+dx*i/steps, y+dy*i/steps, (link.get("width_m") or 300)/2+220))
    return terminals | routes


def compile_cell(cell, buildings, decks):
    col, row = cell
    step = .01/TILE_SIZE
    transform = Affine(step, 0, col/100, 0, step, row/100)
    # Rings may extend beyond a cell edge. Check all nearby decks, including
    # ones across the border, when testing a building returned by this cell.
    nearby_decks = [ring for ring in decks if any(abs(x-col/100-.005)<.035 and
                    abs(y-row/100-.005)<.035 for x, y in ring)]
    shapes, hosts = [], []
    for building in buildings:
        height = math.ceil(building["height_m"]*10)
        for ring in building["rings"]:
            outer = ring["outer"]
            if len(outer) < 3:
                continue
            footprint = {"type":"Polygon", "coordinates":[outer]}
            if overlaps_cleared(nearby_decks, outer):
                mask = rasterize([(footprint, 1)], out_shape=(TILE_SIZE,TILE_SIZE),
                                 transform=transform, all_touched=True, dtype="uint8")
                bins = np.flatnonzero(mask).tolist()
                if bins:
                    hosts.append([height, outer, bins])
            else:
                shapes.append((footprint, height))
    grid = np.zeros((TILE_SIZE,TILE_SIZE), dtype="uint16")
    if shapes:
        rasterize(sorted(shapes, key=lambda shape:shape[1]), out=grid,
                  transform=transform, all_touched=True)
    return grid.astype("<u2").tobytes(), hosts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dashboard", default="http://127.0.0.1:8766")
    parser.add_argument("--out", type=Path, default=ROOT/"data/simulation/operations_buildings.zip")
    from data.simulation.storage_layout import tile_cache
    parser.add_argument("--cache", type=Path, default=tile_cache(ROOT) / "operations_buildings")
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--refresh", action="store_true", help="fetch updated register data even for cached cells")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    def get(path):
        with urlopen(args.dashboard.rstrip("/") + path, timeout=90) as response:
            return json.load(response)
    ports = get("/api/simulation/vertiports")["vertiports"]
    cells = areas(ports, get("/api/simulation/routes"))
    decks = deck_rings(ports)
    # A different deck inventory changes which individual footprints to retain.
    signature = hashlib.sha256(json.dumps([1,decks]).encode()).hexdigest()[:16]
    cache = args.cache/signature
    cache.mkdir(parents=True, exist_ok=True)
    print(f"{len(cells)} requested cells, {len(ports)} vertiports", flush=True)
    if args.check:
        return
    def one(cell):
        col, row = cell
        path = cache/f"{col}_{row}.gz"
        if args.refresh or not path.exists():
            value = get(f"/api/visualization/vworld/buildings/{col}/{row}")
            if value.get("truncated") or tuple(value["cell"]) != cell:
                raise ValueError("incomplete tile")
            grid, hosts = compile_cell(cell, value["buildings"], decks)
            payload = grid + json.dumps(hosts, separators=(",",":")).encode()
            with NamedTemporaryFile(dir=cache, delete=False) as tmp:
                tmp.write(gzip.compress(payload))
            Path(tmp.name).replace(path)
        return cell, path
    def priority(cell):
        return min(math.hypot(cell[0]+.5-p["longitude"]*100, cell[1]+.5-p["latitude"]*100)
                   for p in ports)
    complete, missing = {}, []
    with ThreadPoolExecutor(args.workers) as pool:
        pending = {pool.submit(one, cell):cell for cell in sorted(cells,key=priority)}
        for i, future in enumerate(as_completed(pending), 1):
            try:
                cell, path = future.result()
                complete[cell] = path
            except (OSError, ValueError, KeyError) as error:
                missing.append(pending[future])
                if len(missing) < 5:
                    print(pending[future], type(error).__name__, str(error)[:80], flush=True)
            if i % 100 == 0:
                print(f"{i}/{len(cells)}, {len(missing)} missing", flush=True)
    if not complete or (missing and args.out.exists()):
        raise SystemExit(f"Building archive not replaced: {len(complete)} complete, {len(missing)} missing. "
                         "A retry can reuse the completed cells.")
    hosts = {}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=args.out.parent, delete=False) as temp_file:
        tmp = Path(temp_file.name)
    with ZipFile(tmp, "w", compression=ZIP_DEFLATED) as archive:
        for (col,row), path in sorted(complete.items()):
            key = f"{col}_{row}"
            payload = gzip.decompress(path.read_bytes())
            archive.writestr(key+".bin", payload[:TILE_SIZE**2*2])
            items = json.loads(payload[TILE_SIZE**2*2:])
            if items:
                hosts[key] = items
        archive.writestr("manifest.json", json.dumps(dict(version=1, tile_size=TILE_SIZE,
            source="VWorld LT_C_BLDGINFO; surveyed height or estimated from floors",
            compiled=date.today().isoformat(), cells=sorted(complete), missing=sorted(missing),
            hosts=hosts), separators=(",",":")))
    tmp.replace(args.out)
    print(f"{len(complete)} complete, {len(missing)} missing -> {args.out}")


if __name__ == "__main__":
    main()
