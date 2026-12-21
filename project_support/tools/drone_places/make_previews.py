"""Make the small pictures of the flying places that the drone home's place shelf shows.

    python project_support/tools/drone_places/make_previews.py <folder of pictures> [--suffix high]

Each place's picture (`<place id>_<suffix>.jpg`, photographed in the flight room itself by the capture tool of
data/workspace/logs/runs/20261216-drone-places) is cut to 16:9 round its middle, brought to 320 by 180 and saved as
user_application/web/domains/drone/places/<place id>.webp. Run it again when a place's pad or heading moves.
"""

import json
from pathlib import Path
import sys

from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
INDEX = ROOT / "data/simulation/drone/places.json"
TARGET = ROOT / "user_application/web/domains/drone/places"
SIZE = (320, 180)


def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit(__doc__)
    source = Path(args[0])
    suffix = args[args.index("--suffix") + 1] if "--suffix" in args else "high"
    TARGET.mkdir(parents=True, exist_ok=True)
    listed = [entry["id"] for entry in json.loads(INDEX.read_text(encoding="utf-8"))["places"]]
    for identifier in listed:
        path = source / f"{identifier}_{suffix}.jpg"
        if not path.exists():
            print("no picture for", identifier)
            continue
        picture = Image.open(path).convert("RGB")
        width, height = picture.size
        # The middle of the picture at 16:9.
        wide = min(width, round(height * 16 / 9))
        tall = round(wide * 9 / 16)
        left, top = (width - wide) // 2, (height - tall) // 2
        small = picture.crop((left, top, left + wide, top + tall)).resize(SIZE, Image.LANCZOS)
        out = TARGET / f"{identifier}.webp"
        small.save(out, "WEBP", quality=82, method=6)
        print(identifier, out.stat().st_size, "bytes")
    for stale in TARGET.glob("*.webp"):
        if stale.stem not in listed:
            stale.unlink()
            print("removed", stale.name)


if __name__ == "__main__":
    main()
