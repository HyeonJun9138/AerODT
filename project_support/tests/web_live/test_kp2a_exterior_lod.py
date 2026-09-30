"""The light exterior must be reproducible without modifying the pilot model."""
import hashlib
import json
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[3]
KP2A = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian/kp2a"
SOURCE = KP2A / "flight_kp2a_batched_model.glb"


def test_exterior_lod_builder_preserves_source_and_reduces_draws(tmp_path):
    before = hashlib.sha256(SOURCE.read_bytes()).hexdigest()
    output = tmp_path / "exterior.glb"
    result = subprocess.run([
        "node", str(ROOT / "project_support/tools/visual_assets/build_kp2a_exterior_lod.cjs"),
        str(SOURCE), str(output), before,
    ], cwd=ROOT, text=True, capture_output=True, check=True)
    report = json.loads(result.stdout)
    assert report["primitives"] <= 50
    assert report["triangles"] < 200_000
    assert output.stat().st_size < SOURCE.stat().st_size
    assert hashlib.sha256(SOURCE.read_bytes()).hexdigest() == before
    assert output.read_bytes()[:4] == b"glTF"
    again = tmp_path / "again.glb"
    subprocess.run(["node", str(ROOT / "project_support/tools/visual_assets/build_kp2a_exterior_lod.cjs"),
                    str(SOURCE), str(again), before], cwd=ROOT, check=True, capture_output=True)
    assert hashlib.sha256(again.read_bytes()).hexdigest() == report["sha256"]
