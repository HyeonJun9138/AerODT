"""A photograph of a place's ground on the Web Mercator grid, for checking the map data against it and for taking
real colours from it: the downloaded orthophoto package (NGII, 25 cm, data/workspace/imagery) where it covers, or
the national imagery through a running dashboard's relay (the browser's own path; the key stays in the server).

    python -I photo_mosaic.py <west> <south> <east> <north> <zoom> <output png> [--source ortho|vworld] [--server URL]
Writes the picture and <output>.json with its Mercator bounds.
"""
import argparse
import io
import json
import sqlite3
import sys
import urllib.request
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import TILE, forward, tile_bounds, tiles_covering  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from data.simulation.storage_layout import active_storage, operator_workspace
ORTHO = operator_workspace(ROOT) / "imagery/ngii_ortho/package/ngii_ortho.mbtiles"


def ortho_reader():
    connection = sqlite3.connect(f"file:{ORTHO}?mode=ro", uri=True)

    def read(zoom, x, y):
        row = connection.execute("SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?",
                                 (zoom, x, 2 ** zoom - 1 - y)).fetchone()
        return Image.open(io.BytesIO(row[0])).convert("RGBA") if row else None
    return read


def vworld_reader(server, cookies=None):
    # A development server asks who is there: pass the cookie jar its developer entry wrote (curl -c).
    cookie = ""
    if cookies:
        lines = Path(cookies).read_text(encoding="utf-8").splitlines()
        pairs = [line.split(chr(9)) for line in lines if line.startswith("#HttpOnly_") or (line and not line.startswith("#"))]
        cookie = "; ".join(f"{p[5]}={p[6]}" for p in pairs if len(p) >= 7)
    site = active_storage(ROOT)
    cache = (site.cache if site else ROOT / "data/workspace") / "imagery/vworld_z19_cache"

    def read(zoom, x, y):
        kept = cache / str(zoom) / str(x) / f"{y}.jpg"
        if kept.exists():
            return Image.open(kept).convert("RGBA")
        url = f"{server.rstrip('/')}/api/visualization/vworld/tiles/Satellite/{zoom}/{y}/{x}.jpeg?v=2"
        try:
            headers = {"Sec-Fetch-Site": "same-origin", **({"Cookie": cookie} if cookie else {})}
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30) as reply:
                body = reply.read()
            kept.parent.mkdir(parents=True, exist_ok=True)
            kept.write_bytes(body)
            return Image.open(io.BytesIO(body)).convert("RGBA")
        except Exception:
            return None
    return read


def mosaic(read, zoom, west, south, east, north):
    columns, rows = tiles_covering(zoom, west, south, east, north)
    image = Image.new("RGBA", (TILE * len(columns), TILE * len(rows)), (0, 0, 0, 0))
    missing = 0
    for j, y in enumerate(rows):
        for i, x in enumerate(columns):
            tile = read(zoom, x, y)
            if tile is None:
                missing += 1
                continue
            image.paste(tile.resize((TILE, TILE)), (i * TILE, j * TILE))
    w, _, _, n = tile_bounds(zoom, columns[0], rows[0])
    _, s, e, _ = tile_bounds(zoom, columns[-1], rows[-1])
    return image, (w, s, e, n), missing


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("bounds", nargs=4, type=float)
    cli.add_argument("zoom", type=int)
    cli.add_argument("output", type=Path)
    cli.add_argument("--source", choices=("ortho", "vworld"), default="ortho")
    cli.add_argument("--server", default="http://127.0.0.1:18966")
    cli.add_argument("--cookies", help="cookie jar of a signed-in development server (curl -c)")
    args = cli.parse_args()
    west, south = forward(args.bounds[0], args.bounds[1])
    east, north = forward(args.bounds[2], args.bounds[3])
    read = ortho_reader() if args.source == "ortho" else vworld_reader(args.server, args.cookies)
    image, bounds, missing = mosaic(read, args.zoom, west, south, east, north)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    image.save(args.output)
    args.output.with_suffix(".json").write_text(json.dumps({"zoom": args.zoom, "mercator_bounds": bounds, "source": args.source,
                                                             "size": image.size, "missing_tiles": missing}), encoding="utf-8")
    print(args.output.name, image.size, "missing", missing)


if __name__ == "__main__":
    main()
