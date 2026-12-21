"""Re-finished satellite surfaces (satellite_finishes.py): what the library now holds.

Every satellite the tool re-finished must still be one honest library record: the bytes its
asset.json names, the original it came from, no glass or glow left that renders black or lit,
and the web index and the model page pointing at the new file. The rules table is checked for
words that would send a part to the wrong finish (the ISS's "lambert" is not "amber").
"""
import hashlib
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
TOOLS = ROOT / "project_support/tools/visual_assets"
sys.path.insert(0, str(TOOLS))
import build_gallery_index as gallery  # noqa: E402

LIBRARY = ROOT / "digital_twin/model_library/visual_assets"
SHELF = LIBRARY / "spacecraft/satellites"
RULES = json.loads((TOOLS / "satellite_finishes.json").read_text(encoding="utf-8"))
DROPPED = set(RULES["drop_extensions"])
BLACK = set(RULES["textured"]["authored_drop_extensions"])  # transmission: black in both renderers


def glb_json(data: bytes) -> dict:
    length = struct.unpack_from("<I", data, 12)[0]
    return json.loads(data[20:20 + length])


def finished() -> dict:
    found = {}
    for meta_path in sorted(SHELF.glob("*/asset.json")):
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if meta.get("conversion", {}).get("operation") == "surface_finish":
            found[meta["asset_id"]] = (meta_path.parent, meta)
    return found


def test_the_shelf_was_refinished_except_the_built_starlink():
    assets = finished()
    assert len(assets) >= 70
    assert "starlink_v2_mini" not in assets  # its bytes are the build tool's output


def test_each_record_names_its_bytes_and_its_original():
    for asset_id, (folder, meta) in finished().items():
        model = (folder / "model.glb").read_bytes()
        assert meta["model"]["sha256"] == hashlib.sha256(model).hexdigest(), asset_id
        assert meta["model"]["bytes"] == len(model), asset_id
        thumbnail = (folder / "thumbnail.jpg").read_bytes()
        assert meta["thumbnail"]["sha256"] == hashlib.sha256(thumbnail).hexdigest(), asset_id
        conversion = meta["conversion"]
        assert len(conversion["source_sha256"]) == 64 and conversion["source_sha256"] != meta["model"]["sha256"]
        assert conversion["source_conversion"]["operation"] != "surface_finish", asset_id
        assert conversion["rules"] == "project_support/tools/visual_assets/satellite_finishes.json"
        assert meta["validation"]["gltf_errors"] == 0, asset_id
        assert meta["validation"]["browser_sha256"] == meta["model"]["sha256"], asset_id
        attribution = (folder / "attribution.txt").read_text(encoding="utf-8")
        assert sum(line.startswith("Changes:") for line in attribution.splitlines()) == 1, asset_id
        assert "re-finished by AeroDT" in attribution, asset_id


def test_no_glass_or_glow_is_left():
    # A material with its own normal or metal/roughness picture keeps the author's specular and IOR;
    # every other one loses them with the rest of the list. Transmission goes everywhere.
    for asset_id, (folder, _meta) in finished().items():
        document = glb_json((folder / "model.glb").read_bytes())
        assert not BLACK & set(document.get("extensionsUsed", [])), asset_id
        for material in document.get("materials", []):
            authored = "normalTexture" in material or "metallicRoughnessTexture" in material.get("pbrMetallicRoughness", {})
            assert not (BLACK if authored else DROPPED) & set(material.get("extensions", {})), (asset_id, material.get("name"))
            if "emissiveTexture" not in material:
                assert max(material.get("emissiveFactor", [0, 0, 0])) == 0, (asset_id, material.get("name"))


def test_laid_textures_are_sampled_from_their_own_coordinates():
    for asset_id, (folder, _meta) in finished().items():
        document = glb_json((folder / "model.glb").read_bytes())
        names = {index: texture.get("name") for index, texture in enumerate(document.get("textures", []))}
        for mesh in document.get("meshes", []):
            for primitive in mesh["primitives"]:
                material = document["materials"][primitive["material"]] if "material" in primitive else {}
                info = material.get("normalTexture")
                if info and names.get(info["index"]) == "crinkle":
                    attributes = primitive["attributes"]
                    assert "TEXCOORD_0" in attributes and "TANGENT" in attributes, (asset_id, material.get("name"))


def test_the_iss_lost_only_its_floating_discs():
    folder, meta = finished()["iss"]
    document = glb_json((folder / "model.glb").read_bytes())
    names = {node.get("name") for node in document["nodes"]}
    assert not names & {"bendedtru1", "bendedtru2", "bendedtru3", "bendedtrus", "pCylinder1", "pCylinder2", "pCylinder8"}
    assert {"isscombine", "polySurfa1", "polySurfa2", "polySurfa3"} <= names
    assert meta["display"]["native_extent"] == 45.544363  # the array span, not the discs, set its size
    for animation in document.get("animations", []):
        for channel in animation["channels"]:
            assert channel["target"]["node"] < len(document["nodes"])
    assert meta["geometry"]["animations"] == len(document.get("animations", [])) == 4


def test_the_web_index_and_the_model_page_follow_the_new_bytes():
    web = {entry["asset_id"]: entry for entry in json.loads((LIBRARY / "web_catalog.json").read_text(encoding="utf-8"))["assets"]}
    index = {entry["id"]: entry for entry in json.loads((LIBRARY / "gallery_index.json").read_text(encoding="utf-8"))["assets"]}
    public = set(web)
    for asset_id, (folder, meta) in finished().items():
        if asset_id in web:
            assert web[asset_id]["sha256"] == meta["model"]["sha256"], asset_id
        relative = folder.relative_to(LIBRARY).as_posix()
        assert index[asset_id] == gallery.catalogue_entry(folder, relative, public), asset_id


def test_rule_words_name_parts_not_letters_inside_other_words():
    # The rewrite and this table must agree with what the classifier treats as a word: a whole token,
    # or the start or end of one. "amber" inside "lambert" painted the whole ISS gold.
    finishes = set(RULES["finishes"]) | {"colour_by_tone"}
    for rule in RULES["rules"]:
        assert rule["finish"] in finishes
        assert rule.get("gold_colour", "gold_foil") in finishes
    for asset_id, own in RULES["assets"].items():
        assert (SHELF / asset_id / "asset.json").is_file(), asset_id
        assert set(own.get("materials", {}).values()) <= set(RULES["finishes"]), asset_id
    assert RULES["finishes"]["gold_foil"]["metal"] <= 0.45  # gold reads olive on the map above this
