"""Export the current KP2A front-tilt dependency closure without changing deployment."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import zipfile
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = Path(__file__).with_suffix("")
AIR = Path("models/packages/vehicles/air")
APP = Path("platform/server/uam_flight_runner")
MODULES = ("foundation", "engine/contracts", "engine/simulation", "engine/runtime",
           "solutions/aam/integrated_operations/mission")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def flight_sources():
    """The C++ files of the flight libraries, their runner and their native tests, and every header they include.

    The build files of the five modules also name the calculations of the program itself (aerodt_calculations);
    those are no part of a flight and stay out of the package.
    """
    waiting = [ROOT / APP / name for name in ("main.cpp", "pilot_bridge.cpp", "manual_bridge.cpp")]
    waiting += (TEMPLATE / "source").glob("*.cpp")
    for module in MODULES:
        build = re.sub(r"^aerodt_calculations\([^)]*\)", "", (ROOT / module / "CMakeLists.txt").read_text(encoding="utf-8"), flags=re.M)
        waiting += [ROOT / module / name for name in re.findall(r"\b(?:src|tests)/[\w/]+\.cpp", build)]
    folders = [ROOT / module / "include" for module in MODULES] + [ROOT]
    found = set()
    while waiting:
        path = waiting.pop().resolve()
        if path in found:
            continue
        found.add(path)
        for name in re.findall(r'^\s*#\s*include\s*"([^"]+)"', path.read_text(encoding="utf-8"), re.M):
            header = next((folder / name for folder in (path.parent, *folders) if (folder / name).is_file()), None)
            if header is None:
                raise FileNotFoundError(f"{path.relative_to(ROOT).as_posix()} includes {name}, which is nowhere")
            waiting.append(header)
    return sorted(path for path in found if not path.is_relative_to(TEMPLATE))


def stage(destination):
    destination.mkdir(parents=True, exist_ok=False)
    origins = {}

    def copy(source, relative):
        target = destination / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
        origins[relative.as_posix()] = {
            "source": source.relative_to(ROOT).as_posix(), "sha256": digest(source)}

    # Only native module sources, headers and their existing tests. No deployment,
    # training environment, recorded fleet data, credentials or absolute-path cache.
    # Use the repository's native source layout so each exported build file remains intact.
    for module in MODULES:
        copy(ROOT / module / "CMakeLists.txt", Path("source") / module / "CMakeLists.txt")
    for path in flight_sources():
        copy(path, Path("source") / path.relative_to(ROOT))
    for package in ("tiltrotor_uam/aerodt_airtaxi", "multirotor/aerodt_quadrotor",
                    "tiltrotor_uam/representative1600_v77",
                    "front_tiltrotor_uam/0.1.0", "front_tiltrotor_uam/0.2.0",
                    "joby_tiltrotor_uam/0.1.0", "amvlab_tiltrotor_uam/0.1.0",
                    "tiltrotor_uam/conventional1600/0.1.0"):
        for path in (ROOT / AIR / package).iterdir():
            if path.is_file() and path.suffix in (".hpp", ".json", ".jsonc"):
                copy(path, Path("source") / path.relative_to(ROOT))
    compiler = Path("models/compiler/compile_uam_package.py")
    copy(ROOT / compiler, Path("source") / compiler)
    copy(ROOT / "data/python/aerodt/data/run_logger.py", Path("python/kp2a/run_logger.py"))
    for name in ("rotor_observation_pose.js", "rotor_spin.js", "rotor_linkage.js"):
        copy(ROOT / "visualization/web" / name, Path("viewer") / name)
    visual = ROOT / "models/visual_assets/aircraft/civilian/kp2a"
    metadata = json.loads((visual / "asset.json").read_text(encoding="utf-8"))
    flight = metadata["flight_visual"]
    for name in (flight["path"], flight["distant_path"], "asset.json", "attribution.txt", "thumbnail.jpg"):
        copy(visual / name, Path("visual/kp2a") / name)
    # A scoped manifest without dangling references or legacy rear-shutdown rules.
    rotor_metadata = json.loads(json.dumps(flight["rotors"]))
    for rotor in rotor_metadata["nodes"]:
        rotor.pop("stop_at_tilt_deg", None)
        rotor.pop("start_at_tilt_deg", None)
    bindings = {}
    for pair, authored, side in (
        ("FL", "23_KP2A_PublicParts_PropellerA_CW_L", "L"),
        ("FR", "24_KP2A_PublicParts_PropellerA_CCW_R", "R"),
        ("RL", "25_KP2A_PublicParts_PropellerB_CCW_L", None),
        ("RR", "26_KP2A_PublicParts_PropellerB_CW_R", None),
    ):
        bindings[f"Prop_{pair}_actuator"] = {
            "propeller_node": "AeroDTExport_kari_kp2a_" + authored,
            "tilt_actuator_id": f"Prop_{pair}_tilt_actuator" if side else None,
            "tilt_nodes": ["KP2_front_" + side] if side else [],
            "tilt_actual_rad_field": "rotors.Prop_" + pair + "_actuator.tilt_actual_rad",
            "speed_radps_field": "rotors.Prop_" + pair + "_actuator.speed_radps"}
    write_json(destination / "visual/kp2a/portable_asset.json", {
        "schema_version": 1, "visual_asset_id": "kp2a",
        "path": flight["path"], "sha256": digest(visual / flight["path"]),
        "distant_path": flight["distant_path"], "distant_sha256": digest(visual / flight["distant_path"]),
        "rotors": rotor_metadata, "actuator_bindings": bindings,
        "distant_use": "Static exterior only; individual front tilt/spin rig is not retained. Use path for measured actuator animation.",
        "physical_dimensions_verified": False,
        "animation_driver": "../../viewer/rotor_observation_pose.js",
        "rear_rotors": "use measured speed_radps; tilt_actual_rad is always zero",
        "up_axis": "Y", "forward_axis": "X",
        "attribution": "attribution.txt", "source_metadata": "asset.json"})
    copy(ROOT / "LICENSE", Path("licenses/AeroDT_LICENSE.txt"))
    for path in TEMPLATE.rglob("*"):
        if path.is_file() and "__pycache__" not in path.parts:
            copy(path, path.relative_to(TEMPLATE))
    revision = subprocess.check_output(
        ["git", "-c", f"safe.directory={ROOT.as_posix()}", "rev-parse", "HEAD"],
        cwd=ROOT, text=True).strip()
    write_json(destination / "provenance.json", {
        "schema_version": 1, "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "source_head": revision, "source_is_working_tree_snapshot": True,
        "note": "Per-file hashes identify the exported working files, including local changes.",
        "model": "front_tiltrotor_uam/0.2.0", "controller": "front-tiltrotor-wrench-v3",
        "visual_asset": "kp2a", "files": origins})
    print(destination)


def seal(destination):
    """Finalize only after binaries, observations, docs and verification are present."""
    required = ("specifications/effective_model.json", "validation/result.json",
                "validation/ctest.txt", "validation/viewer.json",
                "bin/aerodt_uam_pilot_front_tiltrotor_operational.dll",
                "bin/aerodt_uam_manual_front_tiltrotor_operational.dll")
    for name in required:
        if not (destination / name).is_file():
            raise FileNotFoundError(f"Required export evidence missing: {name}")
    validation = json.loads((destination / "validation/result.json").read_text())
    if validation["status"] not in ("passed", "completed_with_flight_failures"):
        raise ValueError("Standalone execution failed")
    if validation["status"] == "completed_with_flight_failures" and not validation.get("flight_failures"):
        raise ValueError("Failed acceptance must be explicitly recorded before export")
    if json.loads((destination / "validation/viewer.json").read_text(encoding="utf-8-sig"))["status"] != "passed":
        raise ValueError("Viewer validation did not pass")
    provenance = json.loads((destination / "provenance.json").read_text(encoding="utf-8"))
    for relative, entry in provenance["files"].items():
        if digest(destination / relative) != entry["sha256"]:
            raise ValueError(f"Exported source changed after staging: {relative}")
    archive = destination.with_suffix(".zip")
    if archive.exists():
        raise FileExistsError(archive)
    files = sorted(p for p in destination.rglob("*") if p.is_file()
                   and "__pycache__" not in p.parts and p.name != "checksums.sha256")
    checksum = destination / "checksums.sha256"
    checksum.write_text("".join(f"{digest(p)}  {p.relative_to(destination).as_posix()}\n" for p in files),
                        encoding="utf-8")
    files.append(checksum)
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for path in files:
            z.write(path, f"{destination.name}/{path.relative_to(destination).as_posix()}")
    with zipfile.ZipFile(archive) as z:
        if z.testzip():
            raise ValueError("ZIP integrity check failed")
    archive.with_suffix(".zip.sha256").write_text(f"{digest(archive)}  {archive.name}\n", encoding="ascii")
    print(json.dumps({"archive": str(archive), "bytes": archive.stat().st_size,
                      "files": len(files), "sha256": digest(archive)}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--seal", action="store_true")
    args = parser.parse_args()
    (seal if args.seal else stage)(args.destination.resolve())
