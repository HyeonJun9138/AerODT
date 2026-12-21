"""Rendered ground tiles of one level joined into one picture, for looking at them.

    python -I tiles_mosaic.py <tiles folder> <zoom> <output png> [lon0,lat0,lon1,lat1]
"""
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import TILE  # noqa: E402

folder, zoom, out = Path(sys.argv[1]), int(sys.argv[2]), Path(sys.argv[3])
level = folder / str(zoom)
xs = sorted(int(p.name) for p in level.iterdir())
ys = sorted({int(f.stem) for x in xs for f in (level / str(x)).glob("*.webp")})
image = Image.new("RGBA", ((xs[-1] - xs[0] + 1) * TILE, (ys[-1] - ys[0] + 1) * TILE), (255, 0, 255, 255))
for x in xs:
    for f in (level / str(x)).glob("*.webp"):
        image.paste(Image.open(f).convert("RGBA"), ((x - xs[0]) * TILE, (int(f.stem) - ys[0]) * TILE))
image.save(out)
print(out.name, image.size, "tiles", sum(1 for x in xs for _ in (level / str(x)).glob("*.webp")))
