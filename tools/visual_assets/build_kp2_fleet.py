"""Rebuild the KP-2A, KP2A-SKID and KP-2C flight visuals from their sources, in a stage folder, and publish them.

    python build_kp2_fleet.py <stage folder> stage parts refined cockpit skid prime module finish compact kp2c
    python build_kp2_fleet.py <stage folder> publish

Steps, in order (each reads what the earlier ones left in the stage; the library is written by `publish` alone):
  stage    copy the three asset folders in
  parts    model the exterior parts in Blender (BLENDER names the program); leave it out to use the pinned parts
  refined  build_kp2a_refined_visual: skins, blades, cabin, doors, gear, tilt joint
  cockpit  build_kp2a_cockpit: cockpit, interior light, exterior finish, batching
  skid     build_kp2a_skid_visual: skids and livery
  prime    tag the materials as a finish pass leaves them (build_kp2_finish reads its own published output)
  module   fit_kp2a_cockpit: the shared cockpit module in place of the panel of 2026-11-21
  finish   build_kp2_finish: body finish, pilot kit, distant models, thumbnails, ground footprint
  compact  the SKID's far-fleet model, which the SKID's own builder drops from the record
  kp2c     build_civilian_airframes --vdt-rig and its finish and picture
Use the Python that loads the native modules (web_venv) for kp2c and python_venv (Open3D) for the rest.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parents[1]
sys.path[:0] = [str(TOOLS), str(ROOT)]
LIBRARY = ROOT / "models/visual_assets"
FLEET = LIBRARY / "aircraft/civilian"
NAMES = ("kp2a", "kp2a_skid", "drone_kp2_mini")
NODE_DIR = Path.home() / ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin"


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def footwell_inside_skin(path, refined, clear=.006):
    """Bring the footwell trim's side rails, which run out into the lining, back behind the fuselage skin."""
    import numpy as np
    from build_kp2a_cockpit import Envelope
    from split_rotor_nodes import read_accessor, read_glb, write_glb
    envelope = Envelope(*read_glb(refined))
    doc, blob = read_glb(path)
    blob = bytearray(blob)
    node = next(n for n in doc["nodes"] if n.get("name") == "AeroDT_CockpitFootwell")
    accessor = doc["accessors"][doc["meshes"][node["mesh"]]["primitives"][0]["attributes"]["POSITION"]]
    view = doc["bufferViews"][accessor["bufferView"]]
    if view.get("byteStride", 12) != 12 or accessor["componentType"] != 5126:
        raise ValueError("the footwell trim is expected as plain floats")
    p = np.array(read_accessor(doc, blob, doc["meshes"][node["mesh"]]["primitives"][0]["attributes"]["POSITION"]), dtype="<f4")
    for k in np.flatnonzero(np.abs(p[:, 2]) > .3):
        half = envelope.half(float(p[k, 0]) + 2e-4, float(p[k, 1]) + 3e-4)          # off the skin's own edges
        if np.isfinite(half):
            p[k, 2] = np.sign(p[k, 2]) * min(abs(p[k, 2]), half - clear)
    start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    blob[start:start + p.nbytes] = p.tobytes()
    accessor["min"], accessor["max"] = p.min(axis=0).tolist(), p.max(axis=0).tolist()
    write_glb(path, doc, blob)


class Stage:
    def __init__(self, folder):
        self.root = Path(folder).resolve()
        if LIBRARY in (self.root, *self.root.parents):
            raise ValueError("the stage must be outside the library")
        # The library's own folder order below the stage, so that the KP-2C's builder can write to it as a library.
        self.library = self.root / "library"
        self.fleet = self.library / "aircraft/civilian"
        self.final = self.root / "final"
        self.kp2a = self.fleet / "kp2a"

    def stage(self):
        for name in NAMES:
            if (self.fleet / name).exists():
                shutil.rmtree(self.fleet / name)
            shutil.copytree(FLEET / name, self.fleet / name)

    def parts(self):
        def model(script, *arguments):
            Path(arguments[-1]).parent.mkdir(parents=True, exist_ok=True)
            subprocess.run([os.environ["BLENDER"], "-b", "-t", "1", "--factory-startup", "--python-exit-code", "1", "-P",
                            str(TOOLS / "blender" / script), "--", *map(str, arguments)], check=True)
        model("kp2a_parts.py", FLEET / "kp2a", self.kp2a / "source/parts.glb")
        model("kp2a_skid_parts.py", self.kp2a / "source/parts.glb", self.fleet / "kp2a_skid/source/parts.glb")
        model("kp2c_parts.py", FLEET / "kp2a", self.fleet / "drone_kp2_mini/source/parts.glb")

    def refined(self):
        from build_kp2a_refined_visual import build_refined
        source = self.kp2a / "detailed_cabin_model.glb"
        expected = json.loads((self.kp2a / "asset.json").read_bytes())["flight_visual"]["source_cabin_sha256"]
        print(build_refined(source, self.kp2a / "flight_kp2a_refined_model.glb", self.kp2a / "asset.json", expected_sha256=expected))

    def cockpit(self):
        import build_kp2a_cockpit as cockpit
        cockpit.ASSET, cockpit.REFINED = self.kp2a, self.kp2a / "flight_kp2a_refined_model.glb"
        cockpit.BATCHED = self.kp2a / "flight_kp2a_batched_model.glb"
        cockpit.ROOT, cockpit.WORK = self.root, self.root / "work/kp2a_cockpit"
        sys.argv = ["build_kp2a_cockpit.py"]
        cockpit.main()

    def skid(self):
        import build_kp2a_skid_visual as skid
        skid.LIBRARY, skid.SOURCE, skid.TARGET = self.fleet, self.kp2a, self.fleet / "kp2a_skid"
        skid.build(skid.TARGET)

    def prime(self):
        import build_kp2_finish as finish
        from kp2_finish_mesh import FinishMesh, normal_tangents
        base = None
        for name in ("kp2a", "kp2a_skid"):
            record = self.fleet / name / "asset.json"
            raw = record.read_bytes()
            meta = json.loads(raw)
            spec = meta["flight_visual"]
            path = self.fleet / name / spec["path"]
            scene = FinishMesh(path)
            finish._mark_materials(scene)
            normal_tangents(scene.surfaces)
            scene.write(path.with_suffix(".primed.glb"))
            path.with_suffix(".primed.glb").replace(path)
            spec.update(sha256=sha(path), bytes=path.stat().st_size)
            if meta.get("model", {}).get("path") == spec["path"]:
                meta["model"].update(sha256=spec["sha256"], bytes=spec["bytes"])
            if base is None:
                base = spec["sha256"]
            else:
                spec["variant_of"]["flight_sha256"] = base
            finish._write_asset(record, meta, raw)

    def module(self):
        fitted = self.root / "work/module"
        subprocess.run([sys.executable, str(TOOLS / "fit_kp2a_cockpit.py"), "--source", str(self.fleet), "--output", str(fitted)], check=True)
        import build_kp2_finish as finish
        base = None
        for name in ("kp2a", "kp2a_skid"):
            record = fitted / name / "asset.json"
            raw = record.read_bytes()
            meta = json.loads(raw)
            spec = meta["flight_visual"]
            path = fitted / name / spec["path"]
            footwell_inside_skin(path, self.kp2a / "flight_kp2a_refined_model.glb")
            spec.update(sha256=sha(path), bytes=path.stat().st_size)
            base = base or spec["sha256"]
            if meta.get("model", {}).get("path") == spec["path"]:
                meta["model"].update(sha256=spec["sha256"], bytes=spec["bytes"])
            if "variant_of" in spec:
                spec["variant_of"]["flight_sha256"] = base
            shutil.copy2(path, self.fleet / name)
            finish._write_asset(self.fleet / name / "asset.json", meta, raw)

    def finish(self):
        import build_kp2_finish as finish
        self.final.mkdir(parents=True, exist_ok=True)
        finish.build(self.fleet, self.final, refresh_people=True, kp2a_only=True)

    def compact(self):
        import build_kp2_finish as finish
        folder = self.final / "kp2a_skid"
        record = folder / "asset.json"
        raw = record.read_bytes()
        meta = json.loads(raw)
        spec = meta["flight_visual"]
        spec["compact_path"] = "flight_kp2a_skid_compact_model.glb"
        finish._write_asset(record, meta, raw)
        made = json.loads(subprocess.run(["node", str(TOOLS / "build_kp2a_compact.cjs"), str(record), str(folder / spec["compact_path"])],
                                         stdout=subprocess.PIPE, check=True).stdout)
        spec.update(compact_bytes=made["bytes"], compact_sha256=made["sha256"], compact_source_sha256=spec["distant_sha256"])
        finish._write_asset(record, meta, raw)
        print("kp2a_skid compact", made)

    def kp2c(self):
        import build_civilian_airframes as civilian
        import build_kp2_finish as finish
        folder = self.fleet / "drone_kp2_mini"
        record = folder / "asset.json"
        raw = record.read_bytes()
        meta = json.loads(raw)
        meta["vdt_visual"]["parts"] = {"path": "source/parts.glb", "sha256": sha(folder / "source/parts.glb"),
                                       "modelled_by": "tools/visual_assets/blender/kp2c_parts.py"}
        finish._write_asset(record, meta, raw)
        civilian.build(next(a for a in civilian.AIRCRAFT if a.name == "kp2_mini"), self.library, vdt_rig=True)
        out = self.final / "drone_kp2_mini"
        out.mkdir(parents=True, exist_ok=True)
        finished = out / "vdt_model.glb"
        print("kp2c", finish.finish_model("drone_kp2_mini", folder / "vdt_model.glb", finished))
        shutil.copy2(finished, folder / "vdt_model.glb")
        meta = json.loads(record.read_bytes())
        meta["vdt_visual"]["sha256"] = sha(finished)
        finish._write_asset(record, meta, raw)
        civilian.review_vdt_rig(self.library)
        meta = json.loads(record.read_bytes())
        finish._write_asset(out / "asset.json", meta, raw)
        shutil.copy2(folder / "vdt_preview.webp", out)

    def publish(self):
        for name in NAMES:
            made, target = self.final / name, FLEET / name
            meta = json.loads((made / "asset.json").read_bytes())
            spec = meta["vdt_visual" if name == "drone_kp2_mini" else "flight_visual"]
            files = [spec["path"], *(spec[k] for k in ("distant_path", "compact_path") if k in spec)]
            files += [spec["preview"]["path"]] if "preview" in spec else ["practice.webp", meta["thumbnail"]["path"]]
            for file in files:
                shutil.copy2(made / file, target / file)
            if name == "kp2a":
                shutil.copy2(self.kp2a / "flight_kp2a_refined_model.glb", target)
            (target / "source").mkdir(exist_ok=True)
            shutil.copy2(self.fleet / name / "source/parts.glb", target / "source/parts.glb")
            shutil.copy2(made / "asset.json", target / "asset.json")
            print("published", name, spec["sha256"], *files)


def main():
    if NODE_DIR.exists():
        os.environ["PATH"] = str(NODE_DIR) + os.pathsep + os.environ["PATH"]
        os.environ.setdefault("AERODT_NODE", str(NODE_DIR / "node.exe"))
    stage = Stage(sys.argv[1])
    for step in sys.argv[2:]:
        start = time.time()
        getattr(stage, step)()
        print(f"== {step} {time.time() - start:.0f} s", flush=True)


if __name__ == "__main__":
    main()
