"""Publish the Volocopter VoloCity display airframe (2026-12-14): build, record, and list it in the library.

    python publish_volocity_airframe.py [--views <folder>] [--own-folder-only]

Run in web_venv (the tests rebuild the files there and compare bytes). Writes into
models/visual_assets/aircraft/civilian/volocity/:

- flight_volocity_batched_model.glb      the flown model: exterior, doors, cabin, people (folded), eighteen rotor
                                         nodes; everything fixed is one primitive per material;
- flight_volocity_exterior_lod_model.glb the exterior alone at low detail, one paint and the position lights, for aircraft drawn far away;
- asset.json, attribution.txt, and with --views a 960 x 640 thumbnail.

`--views` is the folder render_aircraft_views.cjs wrote for the flown model (`--portrait fitted --validate yes`): its
thumbnail.jpg becomes the library thumbnail and its render.json the validation record, after checking that it shows
these very bytes. Then the ground footprint, the aircraft's rows in catalog.json and web_catalog.json (no other row
changes) and the Library viewer's index; `--own-folder-only` leaves those shared files to whoever joins several
aircraft at once. Run it again and the same files come out.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

import aircraft_ground_footprint
import build_volocity_airframe as B
import volocity_airframe_geometry as G

ASSET_ID = "volocity"
CATEGORY = "aircraft/civilian"
LIBRARY = B.AIRCRAFT.parents[2]
SPEC = "models/packages/vehicles/air/multirotor/volocity/volocity_spec.json"
NOTE = ("Drawn by AeroDT at the published size of the 2019 design release (volocity_airframe_geometry.py, "
        "blender/volocity_parts.py, build_volocity_airframe.py): egg-shaped two-seat cabin of superellipse sections with a wrap-round tinted canopy, "
        "black upper shell and white lower body, a front-hinged door either side with its jamb, seal, hinges and latch; "
        "rotor rim of an outer ring with twelve motors and six arms forking at six inner motors, every beam filleted into "
        "its housing and sleeved at the bonded joint, the hub on a swept pylon that stands on the roof structure; eighteen "
        "two-blade fixed-pitch rotors: ventilated outrunner bells on cooled housings, blade roots between bolted clamp "
        "plates, each its own node turning about its own +Y, neighbours opposite ways, with its blades and its "
        "parked sweep (what a camera sees of a turning rotor) under it; two canted fins under "
        "the rear beams, skids clamped to faired legs, steps, hatches, louvres, position lights; the shared instrument panel "
        "(cockpit_module.py) on the centre line, side-stick on the console between the seats, thrust lever on the pilot's "
        "outboard armrest, two harnessed seats (pilot to port), lined doors and bulkhead, "
        "the pilot and one passenger as full-size figures of the cast. Nothing tilts. A display model of a real "
        "manufacturer's aircraft from public pictures, not manufacturer geometry.")
ATTRIBUTION = """Volocopter VoloCity display model
Drawn by AeroDT (procedural geometry: tools/visual_assets/volocity_airframe_geometry.py,
blender/volocity_parts.py and build_volocity_airframe.py) from the published dimensions of the 2019 design release and public pictures. No
manufacturer or third-party model file was used, bought or downloaded.

It depicts a real manufacturer's aircraft and carries its name as a livery detail. Volocopter and VoloCity are the
manufacturer's trademarks. The model is not endorsed by the manufacturer and there is no warranty that its shape or
dimensions match the aircraft beyond the published figures it was drawn to.
"""


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_json(path: Path, value) -> None:
    path.write_bytes((json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


def place(items, item, key):
    """Insert before the first item that sorts after it; every other item keeps its place."""
    items.insert(next((k for k, x in enumerate(items) if key(x) > key(item)), len(items)), item)


def dimensions(record):
    """Published figures against what the drawn model measures (metres)."""
    lo, hi = record["box_min_m"], record["box_max_m"]
    reach = max(math.hypot(*[r["hub"][0], r["hub"][2]]) for r in G.rotor_layout()) + G.ROTOR_RADIUS
    rim = G.RIM_RADIUS + G.POD_RADIUS
    return {
        "basis": f"published figures of the 2019 design release ({SPEC}); measured on the drawn model",
        "overall_diameter_including_rotors_m": {"published": G.OVERALL_DIAMETER, "drawn": round(2 * reach, 4),
                                                "note": "the circle the outer rotor tips sweep"},
        "rim_diameter_without_rotors_m": {"published": G.RIM_DIAMETER, "drawn": round(2 * rim, 4),
                                          "note": "across the outer motor housings"},
        "rotor_diameter_m": {"published": G.ROTOR_DIAMETER, "drawn": G.ROTOR_DIAMETER},
        "height_m": {"published": G.HEIGHT, "drawn": round(hi[1] - lo[1], 4), "note": "ground to the spinner tops"},
        "rotor_count": {"published": G.ROTOR_COUNT, "drawn": len(G.rotor_layout())},
        "box_m": {"x": round(hi[0] - lo[0], 4), "y": round(hi[1] - lo[1], 4), "z": round(hi[2] - lo[2], 4),
                  "note": "axis-aligned box at rest, blades pointing away from the rim centre; it is less than the 11.3 m "
                          "circle because no rotor stands straight ahead or abeam"},
        "cabin_m": {"length": round(G.NOSE_X - G.TAIL_X, 3), "width": round(2 * float(G._CAB[:, 3].max()), 3),
                    "height": round(float(G._CAB[:, 2].max()), 3), "floor": G.FLOOR_Y,
                    "note": "drawn round seated people of the cast at full size (pilot 1.78 m, passenger 1.68 m); not published"},
    }


def publish(folder: Path = B.AIRCRAFT, views: Path | None = None, shared: bool = True) -> dict:
    folder.mkdir(parents=True, exist_ok=True)
    flown, far_path = folder / B.OUTPUT, folder / B.FAR_OUTPUT
    record = B.build(flown, far=False)
    far = B.build(far_path, far=True)
    extent = max(h - l for h, l in zip(record["box_max_m"], record["box_min_m"]))
    meta_path = folder / "asset.json"
    previous = json.loads(meta_path.read_bytes()) if meta_path.exists() else {}
    rotors = B.rotor_records()
    cockpit = B.cockpit_profile(record["eyes"], record["panel"])
    model = {"path": B.OUTPUT, "bytes": flown.stat().st_size, "sha256": sha(flown)}
    validation = {"container": "passed", "gltf_validator": "pending", "browser": "pending"}
    thumbnail = previous.get("thumbnail") if (previous.get("thumbnail") or {}).get("source_model_sha256") == model["sha256"] else None
    if previous.get("validation", {}).get("browser_sha256") == model["sha256"]:
        validation = previous["validation"]
    if views is not None:
        report = json.loads((views / "render.json").read_text(encoding="utf-8"))
        if report["sha256"] != model["sha256"]:
            raise ValueError("the views show other bytes than the model just built: render them again")
        if report.get("errors") or report.get("gltf", {}).get("errors", 1):
            raise ValueError(f"the render or the glTF validator reported errors: {report.get('errors')} {report.get('gltf')}")
        validation = {"container": "passed", "gltf_validator": "passed", "browser": "passed",
                      "gltf_validator_version": report["gltf"]["version"], "gltf_errors": report["gltf"]["errors"],
                      "gltf_warnings": report["gltf"]["warnings"], "browser_sha256": report["sha256"],
                      "browser_scope": f"{report['renderer']}: scene load and rendered views, nothing failed; "
                                       f"measured {report['size'][0]:.3f} x {report['size'][1]:.3f} x {report['size'][2]:.3f} m"}
        image = (views / "thumbnail.jpg").read_bytes()
        if not image.startswith(b"\xff\xd8"):
            raise ValueError("the thumbnail must be a JPEG")
        digest = hashlib.sha256(image).hexdigest()
        name = f"thumbnail_flight_{digest[:12]}.jpg"
        shutil.copyfile(views / "thumbnail.jpg", folder / name)
        thumbnail = {"path": name, "bytes": len(image), "sha256": digest, "source_model_sha256": model["sha256"],
                     "variant": "flight", "width": 960, "height": 640,
                     "view": "neutral VTOL front three-quarter, model-specific framing, grey studio background"}
    meta = {
        "title": "Volocopter VoloCity",
        "source": {"provider": "AeroDT", "url": "", "revision": B.VERSION, "original_file": None,
                   "note": "Procedural: drawn by AeroDT from the published dimensions of the 2019 design release and public "
                           "pictures, which were looked at and not kept. No manufacturer or third-party model was used."},
        "rights": {"label": "AeroDT own work", "url": "", "credit": "AeroDT (procedural model)", "public_export": True,
                   "note": "A display model drawn by AeroDT. It depicts a real manufacturer's aircraft and carries its name as a "
                           "livery detail; Volocopter and VoloCity are the manufacturer's trademarks. Not endorsed by the "
                           "manufacturer; no warranty that its shape matches the aircraft beyond the published figures."},
        "representation": "specific",
        "aliases": ["volocity", "volocopter", "volocopter_volocity"],
        "display": {"native_extent": round(extent, 4), "reference_extent_m": round(extent, 4),
                    "scale_basis": "metres, drawn at real size (no display factor): rotor-tip circle 11.3 m, rim 9.3 m, rotors "
                                   "2.3 m, height 2.5 m, the published figures of the 2019 design release",
                    "forward_axis": "+X", "up_axis": "+Y",
                    "extent": dict(zip("xyz", (round(h - l, 4) for h, l in zip(record["box_max_m"], record["box_min_m"])))),
                    "part_count": record["primitives"]},
        "conversion": {"operation": "procedural", "tool": B.TOOL, "geometry": record["geometry"], "modelled": record["modelled"],
                       "parts": {"near": record["parts"], "far": far["parts"], "panel": record["panel"]},
                       "note": "No acquired source file: every surface is generated. The fixed airframe, the doors, the cabin and one "
                               "rotor head are modelled in Blender and pinned in source/parts.glb and source/parts_far.glb; the "
                               "instrument panel, the stick and the lever are the shared cockpit module's, pinned in "
                               "source/cockpit_panel.glb; the two people aboard are figures of the cast (cabin_people.py) seated "
                               "once in python_venv and pinned in source/cabin_people.glb. The models are built from these four "
                               "without Blender."},
        "validation": validation,
        "schema_version": 1,
        "asset_id": ASSET_ID,
        "category": CATEGORY,
        "purpose": "visual_only",
        "model": model,
        "geometry": {"meshes": None, "materials": record["materials"], "animations": 0, "skins": 0, "required_extensions": [],
                     "native_coordinates": "glTF right-handed, metres; +X nose, +Y up, +Z starboard; origin on the ground "
                                           "below the rotor rim centre",
                     "physical_dimensions_verified": False, "rendered_triangles": None},
        "dimensions": dimensions(record),
        **({"thumbnail": thumbnail} if thumbnail else {}),
        "rotors": {**rotors, "note": "The eighteen fixed-pitch rotors, each its own node (the spinner) at its hub with its two "
                                     "blades and its parked sweep under it; the same nodes as flight_visual.rotors."},
        "flight_visual": {
            "path": B.OUTPUT, "sha256": model["sha256"], "bytes": model["bytes"], "source_sha256": model["sha256"],
            "rotors": rotors, "note": NOTE,
            "purpose": "VoloCity visual for the 18-rotor multicopter: Library, operations map and flight views",
            "validation": validation["gltf_validator"],
            "display_extent_m": round(extent, 4), "measured_extent_m": round(extent, 4), "seats": 2,
            "size_basis": "Real size, as published for the 2019 design release: rotor rim 11.3 m across the rotors and 9.3 m "
                          "without them, 2.3 m rotors, 2.5 m high. display_extent_m equals measured_extent_m (no display "
                          "factor): the box at rest is less than 11.3 m because no rotor stands straight ahead or abeam. "
                          "People aboard are full size (pilot 1.78 m, passenger 1.68 m).",
            "distant_path": B.FAR_OUTPUT, "distant_sha256": sha(far_path), "distant_bytes": far_path.stat().st_size,
            "distant_articulated": True,
            "airframe": {"version": B.VERSION, "tool": B.TOOL, "geometry": record["geometry"],
                         "exterior_triangles": record["exterior_triangles"], "materials": record["materials"],
                         "primitives": record["primitives"],
                         "batched": "built batched: everything fixed is one primitive per material under its motion boundary",
                         "far": {"detail": B.FAR_DETAIL, "triangles": far["exterior_triangles"], "materials": far["materials"],
                                 "primitives": far["primitives"]},
                         "glazing": "see-through (alpha 0.80) on the flown model, opaque on the far one",
                         "sweeps": {**record["sweeps"],
                                    "note": "one annulus per rotor over the blade span, parked at a millionth of its size; "
                                            "the flight rigs restore it and draw the shutter's smear on it. The far model "
                                            "has none: its rotors turn as solid blades (no distant_rotor_exposure)."},
                         "rest_pose": "blades point away from the rim centre"},
            "cabin_people": {**{k: v for k, v in record["people"].items() if k not in ("path", "sha256")},
                             "source": record["people"]["path"], "source_sha256": record["people"]["sha256"],
                             "seat_rule": "own seats, cushion 0.34 m over the floor; figures at full size"},
        },
        "cockpit": cockpit,
    }
    from asset_library import read_glb as library_read
    document = library_read(flown.read_bytes())
    meta["geometry"]["meshes"] = len(document.get("meshes", []))
    meta["geometry"]["rendered_triangles"] = int(sum(document["accessors"][p["indices"]]["count"] // 3
                                                     for mesh in document["meshes"] for p in mesh["primitives"]))
    write_json(meta_path, meta)
    (folder / "attribution.txt").write_bytes(ATTRIBUTION.encode("utf-8"))
    footprint = aircraft_ground_footprint.write(ASSET_ID)
    rows = "left as they are"
    if shared:
        rows = catalogue_rows()
        # the Library viewer's index lists every model file of every folder: it belongs to another module, so it is run
        subprocess.run([sys.executable, str(Path(__file__).with_name("build_gallery_index.py"))], check=True)
    return {"flight": {k: meta["flight_visual"][k] for k in ("path", "sha256", "bytes", "distant_path", "distant_sha256",
                                                             "distant_bytes", "display_extent_m")},
            "validation": validation, "thumbnail": (thumbnail or {}).get("path"),
            "footprint_pieces": len(footprint["pieces"]) if footprint else None, "web_catalog": rows}


def library_write(path: Path, value) -> None:
    """Write a catalog in the style it is already in (its line endings, escaping and indent), after checking that
    style reproduces the file as it is: then only the rows that changed differ."""
    raw = path.read_bytes()
    newline = b"\r\n" if b"\r\n" in raw else b"\n"
    original = json.loads(raw)
    for escaped in (False, True):
        if (json.dumps(original, ensure_ascii=escaped, indent=2) + "\n").encode("utf-8").replace(b"\n", newline) == raw:
            break
    else:
        raise ValueError(f"{path.name} is not in a style this tool reproduces: left as it is")
    path.write_bytes((json.dumps(value, ensure_ascii=escaped, indent=2) + "\n").encode("utf-8").replace(b"\n", newline))


def catalogue_rows():
    """Only this aircraft's rows change in catalog.json and web_catalog.json: other rows may hold someone else's
    unfinished work, so the files are not re-derived whole."""
    from asset_library import eligible_for_web
    path = LIBRARY / "catalog.json"
    catalog = json.loads(path.read_text(encoding="utf-8"))
    metadata = f"{CATEGORY}/{ASSET_ID}/asset.json"
    if ASSET_ID not in {row["asset_id"] for row in catalog["assets"]}:
        place(catalog["assets"], {"asset_id": ASSET_ID, "metadata": metadata}, lambda row: row["asset_id"])
        library_write(path, catalog)
    path = LIBRARY / "web_catalog.json"
    web = json.loads(path.read_text(encoding="utf-8"))
    rows = [row for row in web["assets"] if row["asset_id"] != ASSET_ID]
    excluded = [x for x in web["excluded"] if x != ASSET_ID]
    meta = json.loads((LIBRARY / metadata).read_text(encoding="utf-8"))
    if eligible_for_web(meta) and meta.get("thumbnail"):
        base = f"{CATEGORY}/{ASSET_ID}"
        place(rows, {"asset_id": ASSET_ID, "title": meta["title"], "category": meta["category"], "metadata": metadata,
                     "model": f"{base}/{meta['model']['path']}", "thumbnail": f"{base}/{meta['thumbnail']['path']}",
                     "attribution": f"{base}/attribution.txt", "sha256": meta["model"]["sha256"]}, lambda row: row["metadata"])
    else:
        place(excluded, ASSET_ID, lambda x: x)
    if rows != web["assets"] or excluded != web["excluded"]:
        web["assets"], web["excluded"] = rows, excluded
        library_write(path, web)
    return "listed" if any(row["asset_id"] == ASSET_ID for row in rows) else "excluded until validated"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--views", type=Path, help="render_aircraft_views.cjs output for the flown model")
    parser.add_argument("--own-folder-only", action="store_true", help="do not touch the shared catalogues and the gallery index")
    args = parser.parse_args()
    print(json.dumps(publish(views=args.views, shared=not args.own_folder_only), indent=1, ensure_ascii=False))
