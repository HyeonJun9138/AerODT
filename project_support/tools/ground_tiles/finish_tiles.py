"""After a render: a clear tile for every address inside the place's rectangle that has none (the map asks for all of
them, and a missing one is an error there), and the place's line in the index the map reads first.

    python -I finish_tiles.py <tiles folder of the place>
"""
import json
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import forward, tiles_covering  # noqa: E402

folder = Path(sys.argv[1])
manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
b = manifest["bounds"]
west, south = forward(b["west"], b["south"])
east, north = forward(b["east"], b["north"])
clear = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
added = 0
for z in range(manifest["minimum_level"], manifest["maximum_level"] + 1):
    columns, rows = tiles_covering(z, west + 1e-3, south + 1e-3, east - 1e-3, north - 1e-3)
    for x in columns:
        for y in rows:
            path = folder / str(z) / str(x) / f"{y}.webp"
            if not path.exists():
                path.parent.mkdir(parents=True, exist_ok=True)
                clear.save(path, "WEBP", lossless=True)
                added += 1
index_path = folder.parent / "index.json"
index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {"schema_version": 1, "places": {}}
index["places"][manifest["place"]] = {"version": manifest["version"], "bounds": manifest["bounds"]}
index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
print("clear tiles added", added, "index", sorted(index["places"]))
