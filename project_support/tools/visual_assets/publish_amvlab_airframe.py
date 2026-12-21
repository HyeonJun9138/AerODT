"""Publish the redesigned AMVLab six-seat eVTOL (2026-12-16): build, batch, and record it in the library.

    python publish_amvlab_airframe.py [--views <render_aircraft_views.cjs output with thumbnail.jpg and practice.webp>]

Writes, beside the cabin rig they are built from (which stays as it is):

- flight_amvlab_evtol_airframe_model.glb      the cabin rig with the exterior designed again (build_amvlab_airframe.py);
- flight_amvlab_evtol_batched_model.glb       the same with static meshes grouped by material and motion boundary
                                              (static_mesh_batch.py): this is the model the display flies;
- flight_amvlab_evtol_exterior_lod_model.glb  the exterior alone at low detail, for aircraft drawn far away.

Then asset.json (flight_visual: the three files; each rotor's turn as the flight model turns it; the eight tilt
actuators and the joint's design loads; the control surfaces' new hinge axes; what was built), the ground footprint
of the new shape and the Library viewer's index. Run it again and the same files come out.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np

import aircraft_ground_footprint
import amvlab_airframe_geometry as G
import amvlab_tilt_joint as J
from build_amvlab_airframe import AIRCRAFT, FAR_DETAIL, FAR_OUTPUT, OUTPUT, SOURCE, VERSION, build, turn
from static_mesh_batch import batch_glb

BATCHED = "flight_amvlab_evtol_batched_model.glb"
BASIS = ("Lofted with the wing and V tail (build_amvlab_airframe.py): the surface is the aft 28 % (wing) or 34 % (tail) "
         "of the section between ribs, hinged on a line at mid-thickness just behind the cove; a visual hinge, not "
         "manufacturer data")
NOTE = ("Exterior designed again on the flight model's skeleton (build_amvlab_airframe.py, amvlab_airframe_geometry.py, "
        "amvlab_tilt_joint.py): eight tilting nacelles at the rotor stations of amvlab_tiltrotor_uam/0.1.0 on four booms "
        "slung under a tapered high wing, front pullers swinging up and rear pushers swinging down (the Supernal S-A2 "
        "layout); each nacelle on a boom-end fork with a hollow spindle, crank horn and ball-screw actuator; V tail with "
        "ruddervators at the flight model's tail station; superellipse fuselage round the fitted cabin with a wrap-round "
        "windscreen, cabin windows and plug doors; faired tricycle gear; five-blade propellers turning as the flight "
        "model turns them; pearl white over deep blue metallic with a silver line. The cabin, cockpit and occupants are "
        "the cabin rig's (flight_amvlab_evtol_cabin_model.glb). Nacelles authored in cruise; the display tilts them. "
        "A display model, not manufacturer geometry.")
SIZE_BASIS = ("6인승(조종사 1 + 승객 6) 표시 크기: 기체 길이 11.0 m, 날개 폭 15.0 m(날개 면적 35 m², 비행 모델과 같음), "
              "프로펠러 지름 3.12 m, 프로펠러 끝까지 전체 폭 15.80 m. 로터 위치는 비행 모델 amvlab_tiltrotor_uam의 힌지 "
              "위치 그대로(앞뒤 ±2.89 m, 좌우 ±2.59, ±6.34 m). GLB 장면 최대 폭 7.351877724 단위를 15.8 m로 그린다"
              "(단위당 2.149111 m). 제조사 확인 형상이 아닌 표시용이다.")


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_json(path: Path, value, like: bytes) -> None:
    """Write JSON the way the file was written before (its line endings, and whether non-ASCII was escaped)."""
    newline = b"\r\n" if b"\r\n" in like else b"\n"
    escaped = b"\\u" in like
    text = json.dumps(value, ensure_ascii=escaped, indent=2) + "\n"
    path.write_bytes(text.encode("utf-8").replace(b"\n", newline))


def same_sense(new, old):
    """A hinge axis keeps the sign the published one had: the records' mixes were checked against it."""
    new = np.asarray(new, float)
    return [round(float(v), 6) for v in (new if old is None or np.dot(new, old) >= 0 else -new)]


def publish(folder: Path = AIRCRAFT, views: Path | None = None) -> dict:
    meta_path = folder / "asset.json"
    raw = meta_path.read_bytes()
    meta = json.loads(raw)
    flight = meta["flight_visual"]
    source = folder / SOURCE
    record = build(source, folder / OUTPUT)
    far = build(source, folder / FAR_OUTPUT, far=True)
    rotors = flight["rotors"]
    # each propeller turns the way the flight model turns it (the acquired rig turned the starboard four backward)
    for entry in rotors["nodes"]:
        entry["turn"] = turn(int(entry["name"].rsplit("_", 1)[1]))
    links = record.pop("links")
    kinematics = J.kinematics()
    rotors["tilt"]["links"] = links
    rotors["tilt"]["joint"] = J.design_loads(kinematics["arms_m"], max(kinematics["lengths"]))
    axes = record.pop("control_surface_axes")
    for node in rotors["control_surfaces"]["nodes"]:
        node.update(axis=same_sense(axes[node["name"]], node.get("axis")), geometry_basis=BASIS)
    batch = batch_glb(folder / OUTPUT, meta, folder / BATCHED, sha(folder / OUTPUT))
    flight.update(path=BATCHED, sha256=sha(folder / BATCHED), bytes=(folder / BATCHED).stat().st_size,
                  distant_path=FAR_OUTPUT, distant_sha256=sha(folder / FAR_OUTPUT),
                  distant_bytes=(folder / FAR_OUTPUT).stat().st_size, distant_articulated=True, note=NOTE,
                  size_basis=SIZE_BASIS,
                  control_surface_geometry="20261216 lofted with the wing and V tail; hinge lines and axes from the loft")
    flight["airframe"] = {
        **{key: record[key] for key in ("version", "tool", "source", "source_sha256", "exterior_triangles",
                                        "old_exterior_primitives_removed", "old_exterior_nodes_removed",
                                        "interior_vertices_drawn_inside_the_skin")},
        "model": OUTPUT, "model_sha256": sha(folder / OUTPUT),
        "batched": {key: batch[key] for key in ("active_before", "active_after", "groups")},
        "far": {"detail": FAR_DETAIL, "triangles": far["exterior_triangles"]},
        "layout": {"rotor_stations": "amvlab_tiltrotor_uam hinge stations, unchanged",
                   "propeller_diameter_m": round(2 * G.ROTOR_RADIUS / G.M, 3), "blades": G.BLADES,
                   "wing_span_m": round(2 * G.Wing.TIP / G.M, 2),
                   "wing_area_m2": round(2 * G.Wing.TIP * (G.Wing.ROOT_CHORD + G.Wing.TIP_CHORD) / 2 / G.M ** 2, 1),
                   "front": "pullers, swing up", "rear": "pushers, swing down",
                   "reference": "Supernal S-A2 (eight all-tilting rotors forward and aft of the wing on four pylons, V tail)"},
        "glazing": "see-through (alpha 0.78) on the flown model, opaque on the far one",
    }
    if views is not None:
        image = (views / "thumbnail.jpg").read_bytes()
        if not image.startswith(b"\xff\xd8"):
            raise ValueError("the thumbnail must be a JPEG")
        digest = hashlib.sha256(image).hexdigest()
        name = f"thumbnail_flight_{digest[:12]}.jpg"
        shutil.copyfile(views / "thumbnail.jpg", folder / name)
        meta["thumbnail"] = {"path": name, "bytes": len(image), "sha256": digest, "source_model_sha256": flight["sha256"],
                             "variant": "flight", "width": 960, "height": 640,
                             "view": "cruise (nacelles as authored) front three-quarter, model-specific framing, grey studio background"}
        if (views / "practice.webp").is_file():
            shutil.copyfile(views / "practice.webp", folder / "practice.webp")
    else:
        meta["thumbnail"]["source_model_sha256"] = flight["sha256"]
    write_json(meta_path, meta, raw)
    footprint = aircraft_ground_footprint.write(folder.name)
    subprocess.run([sys.executable, str(Path(__file__).with_name("build_gallery_index.py"))], check=True)
    return {"flight": {key: flight[key] for key in ("path", "sha256", "bytes", "distant_path", "distant_sha256", "distant_bytes")},
            "airframe": flight["airframe"], "footprint_pieces": len(footprint["pieces"]) if footprint else None,
            "thumbnail": meta["thumbnail"]["path"], "joint_limit_kNm": rotors["tilt"]["joint"]["design_limit_kNm"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--views", type=Path)
    print(json.dumps(publish(views=parser.parse_args().views), indent=1, ensure_ascii=False))
