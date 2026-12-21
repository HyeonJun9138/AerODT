"""The Library's model index lists what the asset folder holds.

The index is written by project_support/tools/visual_assets/build_gallery_index.py. A rebuilt model changes the
sizes and counts the index quotes, and that is not checked here: only that every catalogued model is listed and
every listed file is there, which is what the Library page needs to open.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))

import build_gallery_index as builder  # noqa: E402

ASSETS = ROOT / "digital_twin/model_library/visual_assets"


def written():
    return json.loads((ASSETS / "gallery_index.json").read_text(encoding="utf-8"))


def test_every_catalogued_model_is_listed_once():
    catalog = json.loads((ASSETS / "catalog.json").read_text(encoding="utf-8"))
    listed = [asset["id"] for asset in written()["assets"]]
    assert len(listed) == len(set(listed))
    assert {record["asset_id"] for record in catalog["assets"]} <= set(listed)


def test_every_listed_file_exists_and_every_model_has_a_group():
    index = written()
    assert index["groups"] == list(builder.GROUPS)
    for asset in index["assets"]:
        assert asset["group"] in builder.GROUPS
        assert asset["variants"], asset["id"]
        for variant in asset["variants"]:
            assert (ASSETS / variant["uri"].removeprefix("/visual-assets/")).is_file(), variant["uri"]


def test_publishing_follows_the_owner_and_the_web_index():
    web = json.loads((ASSETS / "web_catalog.json").read_text(encoding="utf-8"))
    candidates = {asset["asset_id"] for asset in web["assets"]}
    for asset in written()["assets"]:
        if asset["public"]:
            assert asset["id"] in candidates, asset["id"]
    assert not any(asset["public"] for asset in written()["assets"] if asset["id"] in web["excluded"])


def test_groups_follow_the_category_and_the_kind_of_airframe():
    assert builder.group_of("kp2a", "aircraft/civilian") == "uam"
    assert builder.group_of("nasa_tiltwing", "aircraft/civilian") == "uam"
    assert builder.group_of("drone_hex_pro", "aircraft/civilian") == "drone"
    assert builder.group_of("amvlab_a320", "aircraft/civilian") == "aircraft"
    assert builder.group_of("hubble", "spacecraft/satellites") == "satellite"
    assert builder.group_of("aerodt_pilot_01", "people/civilian") == "people"
    assert builder.group_of("kf21_like", "aircraft/military") == "military"
    assert builder.variant_label("flight_kp2a_refined_model") == "정밀 형상"
    assert builder.variant_label("model") == "원본"


def test_kp2_gallery_opens_the_public_rigs_and_their_current_geometry():
    from digital_twin.model_library.visual_catalog import read_visual_catalog
    entries = {row["id"]: row for row in written()["assets"]}
    live = {row["asset_id"]: row for row in read_visual_catalog(ASSETS)["assets"]}
    for key, title in (("kp2a", "KP2A"), ("kp2a_skid", "KP2A-SKID"), ("drone_kp2_mini", "KP2C")):
        folder = ASSETS / "aircraft/civilian" / key
        record = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
        view = record["vdt_visual" if key == "drone_kp2_mini" else "flight_visual"]
        entry = entries[key]
        assert entry["title"] == live[key]["title"] == title
        assert entry == builder.catalogue_entry(folder, folder.relative_to(ASSETS).as_posix(), {key})
        model = entry["variants"][0]
        assert model["uri"].endswith("/" + view["path"])
        assert model["bytes"] == (folder / view["path"]).stat().st_size
    c = entries["drone_kp2_mini"]
    assert len(c["variants"]) == 1  # Never restore the retired five-blade model from browser storage.
    assert c["thumbnail"] == live[c["id"]]["thumbnail"]
    assert c["thumbnail"].endswith("/" + view["preview"]["path"])
    assert c["variants"][0]["uri"] == live[c["id"]]["uri"]
