"""A module bundle carries what its modules declare and imports on its own."""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
TOOL = ROOT / "project_support/tools/export_solution.py"


def test_explicitly_owned_landing_camera_suite_is_exported():
    from project_support.tools.export_solution import files_under, manifest_of

    owned = manifest_of("landing_assist")["owns"]
    suite = "project_support/tests/integration/landing_camera"
    assert suite in owned
    assert ROOT / suite / "test_contracts.py" in files_under(suite)
    assert all("__pycache__" not in p.parts for p in files_under(suite))


def test_import_probe_accepts_a_relative_export_directory(tmp_path, monkeypatch):
    from project_support.tools.export_solution import check_imports

    monkeypatch.chdir(tmp_path)
    target = Path("out") / "kit"
    target.mkdir(parents=True)
    (target / "bundle_only.py").write_text("ready = True", encoding="utf-8")
    assert check_imports(target, ["bundle_only"]) == {"bundle_only": "ok"}


def test_civil_catalog_is_exported_and_vdt_delivery_is_imported_by_its_loader():
    from project_support.tools.export_solution import files_under, manifest_of, module_names

    def owned(*modules):
        return {path for module in modules for item in manifest_of(module)["owns"] for path in files_under(item)}

    base = owned("aircraft_model", "model_configuration")
    dynamics = ROOT / "digital_twin/dynamics"
    assert {dynamics / filename for filename in ("catalog.json", "__init__.py", "plant.py", "civil.py")} <= base
    entry = dynamics / "vdt/vendor/dynamic/physic/fdm_6dof.py"
    assert entry not in base
    flight = owned("drone_sim")
    assert {entry, dynamics / "vdt/runtime.py", dynamics / "vdt/MANIFEST.json"} <= flight
    assert ROOT / "project_support/tools/visual_assets/kp2c_details.py" in flight
    names = module_names(base | flight)
    assert "digital_twin.dynamics.vdt.loader" in names
    assert not any(name.startswith("digital_twin.dynamics.vdt.vendor.") for name in names)


def test_export_follows_the_runtime_behind_a_literal_domain_import():
    from project_support.tools.export_solution import closure

    wrapper = ROOT / "ai_pnp/domains/uam/uam_route_model.py"
    assert ROOT / "ai_pnp/uam_route_model.py" in closure({wrapper})


def test_a_psu_bundle_brings_its_declared_modules_and_imports_in_isolation(tmp_path):
    out = tmp_path / "psu_kit"
    run = subprocess.run([sys.executable, str(TOOL), "--modules", "role_agent_psu", "--out", str(out)],
                         cwd=ROOT, capture_output=True, text=True, timeout=900)
    assert run.returncode == 0, run.stdout + run.stderr
    bundle = json.loads((out / "bundle.json").read_text(encoding="utf-8"))
    # Since the Mission Model left the engine, the PSU no longer drags the day engine along.
    assert {"role_agent_psu", "role_seat", "mission_model"} <= set(bundle["modules"])
    assert "runtime" not in bundle["modules"]
    assert not (out / "digital_twin/simulation/scenario_engine.py").exists()
    assert bundle["import_check"]["failed"] == {}
    assert bundle["import_check"]["modules"] >= 5
    owned = {f["path"] for f in bundle["files"] if f["role"] == "owned"}
    assert "digital_twin/simulation/psu_sequencing.py" in owned
    # Nothing outside the declared modules and their imports is copied.
    assert not (out / "user_application/web").exists()
    assert not (out / "ai_pnp/domains").exists()


def test_a_planned_module_is_named_not_bundled(tmp_path):
    out = tmp_path / "learning"
    run = subprocess.run([sys.executable, str(TOOL), "--solution", "uam/learning_lab", "--out", str(out)],
                         cwd=ROOT, capture_output=True, text=True, timeout=900)
    assert run.returncode == 0, run.stdout + run.stderr
    bundle = json.loads((out / "bundle.json").read_text(encoding="utf-8"))
    assert bundle["planned_not_included"] == ["policy_learning"]
    assert "policy_learning" not in bundle["modules"]


def test_comm_studio_bundle_includes_the_map_and_shared_browser_entry(tmp_path):
    out = tmp_path / "comm"
    run = subprocess.run([sys.executable, str(TOOL), "--modules", "comm_studio", "--out", str(out)],
                         cwd=ROOT, capture_output=True, text=True, timeout=900)
    assert run.returncode == 0, run.stdout + run.stderr
    web = out / "user_application/web"
    for asset in ["domains/workspace_tasks.js", "shell/task_directory.js", "shell/task_directory.css", "dom_builder.js",
                  "domains/uam/studio_kit.js", "startup_resources.js", "domains/uam/comm_studio/entry.js",
                  "domains/uam/planning/geography/korea_cities_20260701.json"]:
        assert (web / asset).is_file()
    assert (out / "digital_twin/visualization/web/building_streaming.js").is_file()
