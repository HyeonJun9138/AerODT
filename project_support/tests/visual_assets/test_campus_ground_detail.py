"""Checks the survey images the campus ground is drawn with (build_campus_ground_detail.py)."""
import json
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
ASSETS = ROOT / "digital_twin/model_library/visual_assets/environment/urban_photography"
FOLDER = ASSETS / "ground_detail"


def kinds(key):
    x, y = key.split("/")
    with Image.open(FOLDER / f"{x}_{y}.png") as image:
        assert image.mode == "RGBA"
        return np.asarray(image)


def test_every_listed_tile_has_its_image_and_no_image_is_unlisted():
    index = json.loads((FOLDER / "index.json").read_bytes())
    assert index["zoom"] == 19
    files = {path.stem.replace("_", "/") for path in FOLDER.glob("*.png")}
    assert files == set(index["tiles"])
    for key, side in index["tiles"].items():
        assert side in (512, 1024)
        assert kinds(key).shape == (side, side, 4)


def test_paint_is_brighter_than_asphalt_and_the_centre_line_is_yellow():
    index = json.loads((FOLDER / "index.json").read_bytes())
    paint = {row["name"]: row for row in index["paint"]}
    assert [paint[name]["code"] for name in ("bar", "centre", "bay", "curb")] == [1, 2, 3, 4]
    assert min(paint["bar"]["ratio"]) > 2.5
    red, green, blue = paint["centre"]["ratio"]
    assert red > green > blue > 1.5
    assert paint["bar"]["shown"] and paint["centre"]["shown"] and not paint["bay"]["shown"] and not paint["curb"]["shown"]


def test_a_tile_with_paint_holds_an_edge_a_kind_and_the_blur_the_photograph_shows():
    index = json.loads((FOLDER / "index.json").read_bytes())
    seen = set()
    for key, side in index["tiles"].items():
        image = kinds(key)
        code = (255 - image[..., 3].astype(int)) // 4
        kind = code % 8
        assert set(np.unique(code)) <= {0, 1, 2, 3, 4, 8, 9, 10, 11, 12}
        inside = image[..., 1] > 127
        if side == 512:
            # Block paving only: no paint edge, kind or blur.
            assert not inside.any() and not kind.any() and not image[..., 2].any()
            continue
        # Paint lies in the tile or just beyond its border, within the edge's range.
        assert image[..., 1].any()
        # Paint has a kind where it lies, and no kind is kept further than the edge's range.
        assert kind[inside].all()
        assert not kind[image[..., 1] == 0].any()
        # The photograph's blur of the paint is only where paint the photograph shows lies nearby.
        shown = image[..., 2] > 12
        assert (image[..., 1][shown] > 0).all()
        drawn_in = inside & np.isin(kind, (3, 4))
        if drawn_in.any():
            assert np.median(image[..., 2][drawn_in]) == 0
        seen |= set(np.unique(kind[inside]))
    assert seen == {1, 2, 3, 4}


def test_grain_is_three_channels_about_one_half():
    with Image.open(ASSETS / "ground_grain.webp") as image:
        assert image.size == (1024, 1024)
        grain = np.asarray(image.convert("RGB"), float) / 255
    assert np.allclose(grain.mean((0, 1)), .5, atol=.02)
    assert (grain.std((0, 1)) > .08).all()
