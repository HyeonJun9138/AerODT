"""Builds the Library's 3D model index from the visual asset folder.

The Library's model page (platform/web/library) lists every model this
repository keeps and lets the operator turn each one under studio lighting. It
needs one small file to list them from: what the model is called, which group
it stands in, where its picture and its GLB files are, how large it is and on
whose terms it may be used. Everything here is read from files that already
exist (catalog.json, each asset.json, the procedural manifests, the GLB
headers); nothing is measured, converted or invented.

    python tools/visual_assets/build_gallery_index.py

writes models/visual_assets/gallery_index.json. Run it
again after models are added, removed or rebuilt.
"""
from __future__ import annotations

import argparse
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if __package__ in (None, ""):
    sys.path.insert(0, str(ROOT))
from models.visual_catalog import KP2_NAMES, display_files  # noqa: E402

ASSETS = ROOT / "models/visual_assets"
OUTPUT = ASSETS / "gallery_index.json"
URL = "/visual-assets"
SCHEMA_VERSION = 1

# The groups the page lists, in order. A model is in exactly one.
GROUPS = ("uam", "drone", "aircraft", "satellite", "people", "facility", "military")
UAM = {"kp2a", "kp2a_skid", "joby_s4", "amvlab_evtol", "projectairsim_airtaxi", "volocity"}
FACILITY = {"poly_flying_gull"}

# What a second GLB beside model.glb is, by file name. The one the dashboard flies is named apart (FLOWN).
VARIANTS = {
    "model": "원본 자료",
    "flight_model": "비행 리그",
    "turnaround_model": "지상 조업",
    "control_surface_model": "조종면",
    "cabin_fitted_model": "객실",
    "cabin_section_fitted_model": "객실 단면",
    "detailed_cabin_model": "객실 상세",
    "boarding_model": "탑승 동작",
}
PATTERNS = (("exterior_lod", "원거리 형상"), ("compact", "간략 형상"), ("refined", "정밀 형상"), ("batched", "묶음 형상"), ("cabin", "객실 형상"))
FLOWN = "운용 형상"
PROCEDURAL_SETS = {
    "luggage": ("수하물", "items"),
    "terminal_furniture": ("터미널 설비", "kinds"),
    "vertiport_facilities": ("버티포트 시설", "assets"),
}


def group_of(asset_id: str, category: str) -> str:
    if category.endswith("/military"):
        return "military"
    if category.startswith("spacecraft"):
        return "satellite"
    if category.startswith("people"):
        return "people"
    if asset_id in FACILITY:
        return "facility"
    if asset_id in UAM or asset_id.startswith("nasa_"):
        return "uam"
    if asset_id.startswith("drone_") or asset_id == "amvlab_drone":
        return "drone"
    return "aircraft"


def glb_header(path: Path) -> dict:
    """The JSON chunk of a GLB: enough to count what the file holds."""
    with path.open("rb") as file:
        head = file.read(20)
        if head[:4] != b"glTF":
            raise ValueError(f"not a GLB: {path}")
        length = struct.unpack("<I", head[12:16])[0]
        return json.loads(file.read(length))


def glb_facts(path: Path) -> dict:
    document = glb_header(path)
    accessors = document.get("accessors", [])
    triangles = 0
    for mesh in document.get("meshes", []):
        for primitive in mesh.get("primitives", []):
            if primitive.get("mode", 4) != 4:
                continue
            index = primitive.get("indices")
            position = primitive.get("attributes", {}).get("POSITION")
            source = index if index is not None else position
            if source is not None and source < len(accessors):
                triangles += int(accessors[source].get("count", 0)) // 3
    clips = [clip.get("name") or f"clip {number + 1}" for number, clip in enumerate(document.get("animations", []))]
    return {
        "bytes": path.stat().st_size,
        "triangles": triangles,
        "materials": len(document.get("materials", [])),
        "textures": len(document.get("images", [])),
        "clips": clips,
        "draco": "KHR_draco_mesh_compression" in document.get("extensionsUsed", []),
    }


def variant_label(stem: str) -> str:
    if stem in VARIANTS:
        return VARIANTS[stem]
    for word, label in PATTERNS:
        if word in stem:
            return label
    return stem.replace("_model", "").replace("_", " ")


def variants_of(folder: Path, relative: str, first: str, flown: bool) -> list[dict]:
    order = list(VARIANTS)
    files = sorted(folder.glob("*.glb"), key=lambda path: (path.name != first, order.index(path.stem)
                                                           if path.stem in order else len(order), path.name))
    return [{"id": path.stem, "label": FLOWN if flown and path.name == first else variant_label(path.stem),
             "uri": f"{URL}/{relative}/{path.name}", **glb_facts(path)} for path in files]


def forward_of(display: dict, flown: bool) -> str | None:
    """Which way the model's nose points, where its record says so: the page's 정면 looks at it."""
    if flown:
        return "+X"  # the flight visuals are built nose toward +X (asset.json flight_visual.note)
    axis = str(display.get("forward_axis", ""))[:2]
    return axis if axis in ("+X", "-X", "+Z", "-Z") else None


def hinges_of(tilt: dict) -> list[dict]:
    """The tilt hinges of a rotor record, each turned by tilt*sign + offset about its axis (rotor_spin.js)."""
    hinges = []
    for node in tilt.get("nodes", []):
        spec = node if isinstance(node, dict) else {"name": node}
        if spec.get("name"):
            sign = spec.get("sign", tilt.get("sign", 1))
            hinges.append({"node": spec["name"], "axis": str(spec.get("axis") or tilt.get("axis") or "z").lower(),
                           "sign": -1 if float(sign) < 0 else 1, "offset_deg": float(spec.get("offset_deg") or 0)})
    return hinges


def motion_of(asset: dict, flight: dict) -> dict:
    """What can be moved on the flown model, as its record gives it: the tilt hinges, the ground doors, the people
    aboard and where their eyes are. The numbers are the dashboard's own (rotor_spin.js, cabin_passengers.js)."""
    cockpit, tilt = asset.get("cockpit") or {}, (flight.get("rotors") or {}).get("tilt") or {}
    motion = {}
    hinges = hinges_of(tilt)
    if hinges:
        motion["tilt"] = hinges
    # The actuators that push the tilting parts round (rotor_linkage.js poses both ends of each from the tilt).
    links = [{key: link[key] for key in ("id", "style", "fixed", "moving_at_cruise", "pivot", "tilt_sign", "barrel_node",
                                         "piston_node", "rod_length") if key in link}
             for link in tilt.get("links", []) if link.get("barrel_node") and link.get("piston_node")]
    if hinges and links:
        motion["links"] = links
    door = cockpit.get("ground_door") or {}
    if (door.get("nodes") or {}).get("right"):
        motion["doors"] = {"nodes": [door["nodes"].get("right"), door["nodes"].get("left")], "open_deg": door.get("open_deg", 75)}
    if cockpit.get("occupant_nodes"):
        motion["occupants"] = {"nodes": cockpit["occupant_nodes"], "pilot": cockpit.get("pilot_node"),
                               "grow": round(1 / float(cockpit.get("occupant_default_scale") or .0001))}
    ahead = cockpit.get("forward") or [1, 0, 0]
    views = []
    if cockpit.get("eye"):
        views.append({"id": "pilot", "label": "조종사", "eye": cockpit["eye"], "forward": ahead, "hide": cockpit.get("pilot_node")})
    for view in cockpit.get("viewpoints", []):
        views.append({"id": view["id"], "label": view.get("label", view["id"]), "eye": view["eye"],
                      "forward": view.get("forward") or ahead, "hide": view.get("occupant_node")})
    if views:
        motion["views"] = views
    rpm = (flight.get("propeller_blades") or {}).get("hover_rpm")
    if rpm:
        motion["rpm"] = rpm
    # The landing gear and the control surfaces as the operations map's own rigs take them (gear_pose.js,
    # control_surface_pose.js), and the way aboard as its boarding walks take it (passenger_boarding.py).
    gear = flight.get("landing_gear") or {}
    if gear.get("legs"):
        motion["gear"] = gear
    surfaces = (flight.get("rotors") or {}).get("control_surfaces") or {}
    if surfaces.get("nodes"):
        motion["surfaces"] = [{"name": node["name"], "axis": node["axis"], "mix": node["mix"], "limit_deg": node["limit_deg"]}
                              for node in surfaces["nodes"]]
    path = door.get("cabin_path") or {}
    if door.get("right_m") and path.get("seat_approaches_m") and cockpit.get("occupant_nodes"):
        motion["boarding"] = {"door": [door.get("forward_m", 0.0), door["right_m"], door.get("height_m", 0.0)],
                              "floor_m": path.get("floor_height_m"), "entry": path.get("entry_waypoints_m", []),
                              "seats": path["seat_approaches_m"],
                              **{key: path[key] for key in ("walk_height_m", "walk_width_m") if key in path}}
    return motion


def parts_of(asset: dict) -> dict:
    """The panels and wheels of a small drone (asset.json moving_parts), for the rigs that move the flown airframes'.
    A nose wheel the gear rig steers is left to it."""
    parts, motion = asset.get("moving_parts") or {}, {}
    gear = parts.get("landing_gear") or {}
    if gear.get("legs"):
        motion["gear"] = gear
    steered = {leg["steer"]["node"] for leg in gear.get("legs", []) if leg.get("steer")}
    surfaces = [{key: node[key] for key in ("name", "axis", "mix", "limit_deg")}
                for node in (parts.get("control_surfaces") or {}).get("nodes", []) if node.get("mix") and node["name"] not in steered]
    if surfaces:
        motion["surfaces"] = surfaces
    return motion


def catalogue_entry(folder: Path, relative: str, public: set[str]) -> dict:
    asset = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    display, rights, source = asset.get("display", {}), asset.get("rights", {}), asset.get("source", {})
    # The model the dashboard flies is the one a visitor expects to see first, at the size it is flown at.
    flight = asset.get("flight_visual", {})
    flown = bool(flight.get("path")) and (folder / flight["path"]).exists()
    mesh, picture = display_files(asset)
    # An aircraft the live map draws by the dozen keeps a light model there; the Library opens on its close one.
    close = {} if flown else asset.get("library_first") or {}
    first = flight["path"] if flown else close.get("path") or mesh["path"]
    if asset["asset_id"] == "drone_kp2_mini":
        # The five-blade source is a build input. Saved selections of that variant
        # fall back to the two-blade model using the gallery's normal first variant.
        path = folder / first
        variants = [{"id": path.stem, "label": FLOWN, "uri": f"{URL}/{relative}/{first}", **glb_facts(path)}]
    else:
        variants = variants_of(folder, relative, first, flown)
        if close:
            for variant in variants:
                if variant["id"] == Path(mesh["path"]).stem:
                    variant["label"] = FLOWN
    extent = (flight.get("display_extent_m") if flown else None) or display.get("reference_extent_m") \
        or display.get("reference_height_m")
    thumbnail = picture.get("path")
    rotors = (flight.get("rotors") if flown else None) or asset.get("rotors", {})
    entry = {
        "id": asset["asset_id"],
        "title": KP2_NAMES.get(asset["asset_id"], asset.get("title") or asset["asset_id"]),
        "group": group_of(asset["asset_id"], asset.get("category", "")),
        "category": asset.get("category", ""),
        "thumbnail": f"{URL}/{relative}/{thumbnail}" if thumbnail and (folder / thumbnail).exists() else None,
        "extent_m": round(float(extent), 3) if extent else None,
        "representation": asset.get("representation", ""),
        "forward": forward_of(display, flown),
        "provider": source.get("provider", ""),
        "rights": {"label": rights.get("label", ""), "credit": rights.get("credit", ""), "url": rights.get("url", ""),
                   "attribution": f"{URL}/{relative}/attribution.txt" if (folder / "attribution.txt").exists() else None},
        # A candidate for publishing: the owner allows export and the web index took it.
        "public": bool(rights.get("public_export")) and asset["asset_id"] in public,
        "variants": variants,
    }
    # A rotor may turn about its own axis (a tiltrotor's lifting rotors about Y, its pulling ones about Z): the
    # record says so per node, and the viewer turns each about the axis it names.
    spin = [{"node": node["name"], "turn": node.get("turn", 1),
             **({"axis": str(node["axis"]).lower()} if node.get("axis") else {}),
             **({"blur": node["blur_node"]} if node.get("blur_node") else {})}
            for node in rotors.get("nodes", []) if node.get("name")]
    if spin:
        entry["spin"] = {"axis": rotors.get("axis", "y"), "nodes": spin}
    # A model that is not flown still tilts if its own record says which parts do (the KP-2 Mini, NASA's tiltrotors).
    hinges = [] if flown else hinges_of(rotors.get("tilt") or {})
    motion = motion_of(asset, flight) if flown else {**({"tilt": hinges} if hinges else {}), **parts_of(asset)}
    if motion:
        entry["motion"] = motion
    return entry


def procedural_entries() -> list[dict]:
    entries = []
    for name, (label, key) in PROCEDURAL_SETS.items():
        folder = ASSETS / "procedural" / name
        manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        items = manifest[key]
        rows = items.items() if isinstance(items, dict) else ((Path(item["file"]).stem, item) for item in items)
        for item_id, item in rows:
            path = folder / item["file"]
            if not path.exists():
                continue
            size = item.get("size_m") or [*(item.get("footprint_m") or []), item.get("height_m") or 0]
            extent = max((float(value) for value in size), default=0)
            title = item.get("title") or item_id.replace("_", " ")
            entries.append({
                "id": f"{name}_{item_id}", "title": title, "group": "facility", "category": f"procedural/{name}",
                "set": label, "thumbnail": None, "extent_m": round(extent, 3) if extent else None, "metres": True,
                "representation": "generic", "provider": "AeroDT",
                "rights": {"label": "AeroDT own work", "credit": "AeroDT", "url": "", "attribution": None},
                "public": False,
                "variants": [{"id": path.stem, "label": "기본", "uri": f"{URL}/procedural/{name}/{path.name}",
                              **glb_facts(path)}],
            })
    return entries


def build() -> dict:
    catalog = json.loads((ASSETS / "catalog.json").read_text(encoding="utf-8"))
    web = json.loads((ASSETS / "web_catalog.json").read_text(encoding="utf-8"))
    public = {asset["asset_id"] for asset in web.get("assets", [])}
    entries = []
    for record in catalog["assets"]:
        relative = str(Path(record["metadata"]).parent).replace("\\", "/")
        entries.append(catalogue_entry(ASSETS / relative, relative, public))
    entries.extend(procedural_entries())
    entries.sort(key=lambda entry: (GROUPS.index(entry["group"]), entry.get("set", ""), entry["title"].casefold()))
    return {
        "schema_version": SCHEMA_VERSION,
        "generator": "tools/visual_assets/build_gallery_index.py",
        "groups": list(GROUPS),
        "assets": entries,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="exit 1 when the written index is out of date")
    arguments = parser.parse_args()
    text = json.dumps(build(), ensure_ascii=False, indent=1) + "\n"
    if arguments.check:
        current = OUTPUT.read_text(encoding="utf-8") if OUTPUT.exists() else ""
        raise SystemExit(0 if current == text else 1)
    OUTPUT.write_text(text, encoding="utf-8", newline="\n")
    index = json.loads(text)
    counts = {group: sum(entry["group"] == group for entry in index["assets"]) for group in GROUPS}
    files = sum(len(entry["variants"]) for entry in index["assets"])
    print(f"{OUTPUT.relative_to(ROOT)}: {len(index['assets'])} models, {files} files, {counts}")


if __name__ == "__main__":
    main()
