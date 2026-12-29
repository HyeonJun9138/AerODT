"""Publish the redrawn Joby S4 (2026-11-25, joints and details 2026-12-29): build, batch, and record it in the library.

    python publish_joby_airframe.py [--thumbnail portrait.jpg] [--practice picture.webp] [--no-gallery]

Writes, beside the cabin rig they are built from (which stays as it is):

- flight_joby_s4_airframe_model.glb      the cabin rig with the exterior drawn again (build_joby_airframe.py);
- flight_joby_s4_batched_model.glb       the same with static meshes grouped by material and motion boundary
                                         (static_mesh_batch.py): this is the model the display flies;
- flight_joby_s4_exterior_lod_model.glb  the exterior alone at low detail, for aircraft drawn far away;
- flight_joby_s4_compact_model.glb       the same lighter still, for the most distant aircraft of a crowded scene.

Then asset.json (flight_visual: the three files, the control surfaces' new hinge axes, what was built), the ground
footprint of the new shape and the Library viewer's index. A 960 x 640 portrait given with --thumbnail becomes the
library thumbnail. Run it again and the same files come out. After a new cabin rig, run it once with no argument.

The joints, hubs, gear and fairings come from source/parts.glb, which blender/joby_s4_parts.py writes; this tool does
not need Blender.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

import aircraft_ground_footprint
from build_joby_airframe import (AIRCRAFT, COMPACT_DETAIL, COMPACT_OUTPUT, FAR_DETAIL, FAR_OUTPUT, OUTPUT, SOURCE, build,
                                  link_records, rotor_records)
from static_mesh_batch import batch_glb

BATCHED = "flight_joby_s4_batched_model.glb"
BASIS = ("Lofted with the wing and tail (build_joby_airframe.py): the surface is the aft 30 % of the section between "
         "ribs, hinged on a line at mid-thickness just behind the cove; a visual hinge, not manufacturer data")
NOTE = ("Exterior drawn again as lofted surfaces on the acquired model's skeleton (build_joby_airframe.py, "
        "joby_airframe_geometry.py): superellipse fuselage on the acquired shell's envelope, gull wing and V tail with "
        "aerofoil sections and separate control surfaces. Joints modelled in Blender (blender/joby_s4_parts.py): inboard "
        "heads in boom forks, each turned by a screw actuator on a crank; wing-tip and tail pods on ring bearings; "
        "spinners, hubs and pitch bearings that turn with five twisted blades; hinge brackets, coves, fairings, brakes, "
        "torque links. Legs that give, a steered nose leg and wheels that roll (evtol_running_gear.py). Motion-blur sweeps for the six propellers. See-through tinted glazing in a black canopy band, "
        "pearl white over graphite, N542AJ-inspired lettering. The cabin, cockpit, occupants and "
        "every rig node are the cabin rig's (flight_joby_s4_cabin_model.glb). Rotors authored up (VTOL); the display "
        "tilts them. Static meshes are grouped by material and motion boundary for the flight display. "
        "A display model from public pictures, not manufacturer geometry.")


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_json(path: Path, value, like: bytes) -> None:
    """Write JSON the way the file was written before (its line endings, and whether non-ASCII was escaped)."""
    newline = b"\r\n" if b"\r\n" in like else b"\n"
    escaped = b"\\u" in like
    text = json.dumps(value, ensure_ascii=escaped, indent=2) + "\n"
    path.write_bytes(text.encode("utf-8").replace(b"\n", newline))


def publish(folder: Path = AIRCRAFT, thumbnail: Path | None = None, practice: Path | None = None, gallery: bool = True) -> dict:
    meta_path = folder / "asset.json"
    raw = meta_path.read_bytes()
    meta = json.loads(raw)
    flight = meta["flight_visual"]
    source = folder / SOURCE
    record = build(source, folder / OUTPUT)
    far = build(source, folder / FAR_OUTPUT, far=FAR_DETAIL)
    compact = build(source, folder / COMPACT_OUTPUT, far=COMPACT_DETAIL)
    # what moves: named before the meshes are grouped, so that none of it is merged into its neighbour
    exposure = rotor_records()
    for node in flight["rotors"]["nodes"]:
        node.update(exposure[node["name"]])
    tilt = flight["rotors"]["tilt"]
    for node in tilt["nodes"]:
        node["sign"] = -1                 # all six thrust lines swing forward (docs/adr/20261119_joby_six_tilt.md)
    tilt["links"] = link_records()
    flight["landing_gear"] = record["landing_gear"]
    axes = record.pop("control_surface_axes")
    for node in flight["rotors"]["control_surfaces"]["nodes"]:
        node.update(axis=axes[node["name"]], geometry_basis=BASIS)
    batch = batch_glb(folder / OUTPUT, meta, folder / BATCHED, sha(folder / OUTPUT))
    flight.update(path=BATCHED, sha256=sha(folder / BATCHED), bytes=(folder / BATCHED).stat().st_size,
                  distant_path=FAR_OUTPUT, distant_sha256=sha(folder / FAR_OUTPUT),
                  distant_bytes=(folder / FAR_OUTPUT).stat().st_size, distant_articulated=True, distant_rotor_exposure=True,
                  compact_path=COMPACT_OUTPUT, compact_bytes=(folder / COMPACT_OUTPUT).stat().st_size,
                  compact_sha256=sha(folder / COMPACT_OUTPUT), compact_source_sha256=sha(folder / FAR_OUTPUT), note=NOTE,
                  control_surface_geometry="20261125 lofted with the wing and tail; hinge lines and axes from the loft")
    flight["airframe"] = {
        **{key: record[key] for key in ("version", "tool", "source", "source_sha256", "exterior_triangles",
                                        "old_exterior_primitives_removed", "old_exterior_nodes_removed",
                                        "interior_vertices_drawn_inside_the_skin", "sweep_triangles",
                                        "unseen_triangles_left_out", "unseen", "parts")},
        "model": OUTPUT, "model_sha256": sha(folder / OUTPUT),
        "batched": {key: batch[key] for key in ("active_before", "active_after", "groups")},
        "far": {"detail": FAR_DETAIL, "triangles": far["exterior_triangles"] + far["sweep_triangles"]},
        "compact": {"detail": COMPACT_DETAIL, "triangles": compact["exterior_triangles"] + compact["sweep_triangles"]},
        "glazing": "see-through (alpha 0.80) on the flown model, opaque on the far one",
    }
    if thumbnail is not None:
        image = thumbnail.read_bytes()
        if not image.startswith(b"\xff\xd8"):
            raise ValueError("the thumbnail must be a JPEG")
        digest = hashlib.sha256(image).hexdigest()
        name = f"thumbnail_flight_{digest[:12]}.jpg"
        shutil.copyfile(thumbnail, folder / name)
        meta["thumbnail"] = {"path": name, "bytes": len(image), "sha256": digest, "source_model_sha256": flight["sha256"],
                             "variant": "flight", "width": 960, "height": 640,
                             "view": "neutral VTOL front three-quarter, model-specific framing, grey studio background"}
    else:
        meta["thumbnail"]["source_model_sha256"] = flight["sha256"]
    if practice is not None:
        image = practice.read_bytes()
        if image[:4] != b"RIFF" or image[8:12] != b"WEBP":
            raise ValueError("the practice picture must be a WebP")
        shutil.copyfile(practice, folder / "practice.webp")
    write_json(meta_path, meta, raw)
    footprint = aircraft_ground_footprint.write(folder.name)
    # the Library viewer's index lists every model file of the folder: it belongs to another module, so it is run
    if gallery:
        subprocess.run([sys.executable, str(Path(__file__).with_name("build_gallery_index.py"))], check=True)
    return {"flight": {key: flight[key] for key in ("path", "sha256", "bytes", "distant_path", "distant_sha256", "distant_bytes",
                                                    "compact_path", "compact_sha256", "compact_bytes")},
            "airframe": flight["airframe"], "footprint_pieces": len(footprint["pieces"]) if footprint else None,
            "thumbnail": meta["thumbnail"]["path"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--thumbnail", type=Path)
    parser.add_argument("--practice", type=Path, help="a WebP for the practice list's card")
    parser.add_argument("--no-gallery", action="store_true", help="leave the Library viewer's index alone")
    args = parser.parse_args()
    print(json.dumps(publish(thumbnail=args.thumbnail, practice=args.practice, gallery=not args.no_gallery), indent=1))
