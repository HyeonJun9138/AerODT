"""Trim the Library card's render and write the picture the card shows.

    python finish_library_card.py <library_card.png> [--out <library.webp>] [--width 800]

The render (render_library_card.cjs) is drawn at twice the size it is kept at; this cuts away the empty margin, brings
it down with a Lanczos filter, which is what smooths its edges, and saves it as WebP with its transparency.
"""
import argparse
from pathlib import Path

from PIL import Image

CARD = (Path(__file__).resolve().parents[2] / 'project_support') / "platform/web/shell/branding/domains/library.webp"


def finish(source: Path, out: Path, width: int) -> dict:
    image = Image.open(source).convert("RGBA")
    box = image.getchannel("A").getbbox()
    image = image.crop(box)
    size = (width, round(image.height * width / image.width))
    image = image.resize(size, Image.LANCZOS)
    image.save(out, "WEBP", quality=92, method=6, exact=False)
    return {"file": str(out), "size": list(size), "bytes": out.stat().st_size, "trimmed_from": list(box)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("source", type=Path)
    parser.add_argument("--out", type=Path, default=CARD)
    parser.add_argument("--width", type=int, default=800)
    args = parser.parse_args()
    print(finish(args.source, args.out, args.width))
