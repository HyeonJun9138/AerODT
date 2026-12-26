"""Dependency closure and asset portability of the explicit front-tilt export."""
import importlib.util
import json
import re
from pathlib import Path
import struct
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location(
    "export_front_tiltrotor_module", ROOT / "tools/export_front_tiltrotor_module.py")
exporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)


def glb_json(path):
    data = path.read_bytes()
    magic, version, length = struct.unpack_from("<III", data)
    assert magic == 0x46546C67 and version == 2 and length == len(data)
    size, kind = struct.unpack_from("<II", data, 12)
    assert kind == 0x4E4F534A
    return json.loads(data[20:20+size])


def test_portable_source_model_and_visual_closure(tmp_path):
    destination = tmp_path / "다른 폴더" / "kp2a"
    exporter.stage(destination)
    provenance = json.loads((destination / "provenance.json").read_text(encoding="utf-8"))
    assert provenance["model"] == "front_tiltrotor_uam/0.2.0"
    for relative, entry in provenance["files"].items():
        assert exporter.digest(destination / relative) == entry["sha256"]
    # Whoever gets the package has neither AeroDT nor its compiled extension.
    subprocess.run([sys.executable, "-I", "-c", f"import sys; sys.path.insert(0, {str(destination / 'python')!r}); import kp2a"],
                   cwd=tmp_path, check=True)
    sources = [name for name in provenance["files"] if name.endswith((".cpp", ".hpp"))]
    assert "source/models/packages/vehicles/air/kp2a_tiltrotor_uam/0.1.0/kp2a_tiltrotor_config.hpp" in sources
    assert not [name for name in sources if re.search(r"/bindings/|/aerodt/engine/simulation/[^/]+$|/aerodt/foundation/(numeric|records)/", name)], \
        "the calculations of an operating day stay at home"
    contract = "include/aerodt/engine/contracts/state_snapshot.hpp"
    bundle_path = f"source/engine/contracts/{contract}"
    assert provenance["files"][bundle_path]["source"] == f"engine/contracts/{contract}"
    assert provenance["files"]["source/engine/contracts/CMakeLists.txt"]["source"] == "engine/contracts/CMakeLists.txt"
    package = destination / "source" / exporter.AIR
    for name in ("front_tiltrotor_uam/0.2.0/front_tiltrotor_operational_config.hpp",
                 "front_tiltrotor_uam/0.1.0/front_tiltrotor_config.hpp",
                 "joby_tiltrotor_uam/0.1.0/joby_tiltrotor_config.hpp",
                 "amvlab_tiltrotor_uam/0.1.0/amvlab_tiltrotor_config.hpp",
                 "tiltrotor_uam/conventional1600/0.1.0/conventional1600_config.hpp",
                 "tiltrotor_uam/representative1600_v77/representative_config_v77.hpp",
                 "tiltrotor_uam/aerodt_airtaxi/model.jsonc"):
        assert (package / name).is_file()
    visual = destination / "visual/kp2a"
    manifest = json.loads((visual / "portable_asset.json").read_text())
    for key in ("path", "distant_path"):
        model = glb_json(visual / manifest[key])
        assert all("uri" not in b for b in model.get("buffers", []))
        assert all("uri" not in i for i in model.get("images", []))
        if key == "distant_path":
            assert "Static exterior only" in manifest["distant_use"]
            continue
        names = {n.get("name") for n in model["nodes"]}
        for rotor in manifest["rotors"]["nodes"]:
            assert rotor["name"] in names
        for node in manifest["rotors"]["tilt"]["nodes"]:
            assert (node if isinstance(node, str) else node["name"]) in names
        for rotor_id, binding in manifest["actuator_bindings"].items():
            assert binding["propeller_node"] in names
            assert bool(binding["tilt_actuator_id"]) == rotor_id.startswith(("Prop_FL", "Prop_FR"))
        assert all("stop_at_tilt_deg" not in r for r in manifest["rotors"]["nodes"])
    assert not (destination / "source/configs").exists()
    assert not list(destination.rglob("CMakeCache.txt"))
    assert not list(destination.rglob("*.dll"))  # binaries must be built from the exported source
