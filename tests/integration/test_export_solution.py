"""A module bundle carries what its modules declare and imports on its own."""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools/export_solution.py"


def test_explicitly_owned_landing_camera_suite_is_exported():
    from tools.export_solution import files_under, manifest_of, module_names

    owned = manifest_of("landing_assist")["owns"]
    suite = "tests/integration/landing_camera"
    assert suite in owned
    files = files_under(suite)
    assert ROOT / suite / "test_contracts.py" in files
    assert module_names(files) == []
    assert all("__pycache__" not in p.parts for p in files_under(suite))


def test_import_probe_accepts_a_relative_export_directory(tmp_path, monkeypatch):
    from tools.export_solution import check_imports

    monkeypatch.chdir(tmp_path)
    target = Path("out") / "kit"
    target.mkdir(parents=True)
    (target / "bundle_only.py").write_text("ready = True", encoding="utf-8")
    assert check_imports(target, ["bundle_only"]) == {"bundle_only": "ok"}


def test_a_package_that_is_not_installed_here_is_named_and_is_no_fault_of_the_bundle():
    from tools.export_solution import packages_lacking

    none = "ModuleNotFoundError: No module named "
    assert packages_lacking({"learning": none + "'torch.nn'", "pictures": none + "'torch'", "flight": "ok",
                             "forgotten": none + "'engine.flight'", "delivery": none + "'dynamic'",
                             "broken": "ImportError: cannot import name 'torch'"}) == {"torch": ["learning", "pictures"]}


def test_civil_catalog_is_exported_and_vdt_delivery_is_imported_by_its_loader():
    from tools.export_solution import files_under, manifest_of, module_names

    def owned(*modules):
        return {path for module in modules for item in manifest_of(module)["owns"] for path in files_under(item)}

    base = owned("aircraft_model", "model_configuration")
    dynamics = ROOT / "engine/dynamics"
    assert {dynamics / filename for filename in ("catalog.json", "__init__.py", "plant.py", "civil.py")} <= base
    entry = dynamics / "vdt/vendor/dynamic/physic/fdm_6dof.py"
    assert entry not in base
    flight = owned("drone_sim")
    assert {entry, dynamics / "vdt/runtime.py", dynamics / "vdt/MANIFEST.json"} <= flight
    assert ROOT / "tools/visual_assets/kp2c_details.py" in flight
    names = module_names(base | flight)
    assert "engine.dynamics.vdt.loader" in names
    assert not any(name.startswith("engine.dynamics.vdt.vendor.") for name in names)


def test_export_includes_prediction_proof_and_server_package():
    from tools.export_solution import closure, module_parts, resolve

    model = ROOT / "intelligence/prediction/uam/uam_route_model.py"
    assert ROOT / "models/uam_route_implementation.py" in closure({model})
    server = ROOT / "platform/server/web_dashboard/credentials.py"
    assert resolve("server.web_dashboard.credentials") == server
    assert module_parts(server) == ("server", "web_dashboard", "credentials")
    assert ROOT / "platform/server/__init__.py" in closure({server})
    assert resolve("platform") is None


def test_a_calculation_in_cpp_brings_its_sources_and_the_built_library():
    from tools.export_solution import native_files

    files = {path.relative_to(ROOT).as_posix() for path in native_files({ROOT / "engine/simulation/terminal_reservations.py"})}
    assert {"engine/simulation/bindings/terminal_reservations.cpp", "engine/simulation/src/terminal_reservations.cpp",
            "engine/simulation/include/aerodt/engine/simulation/terminal_reservations.hpp",
            "models/src/terminal_paths.cpp", "engine/simulation/bindings/mission_phases.cpp"} <= files
    assert (ROOT / "engine/live_twin/domains/satellite/src/sgp4_orbit.cpp").is_file()
    assert "engine/live_twin/domains/satellite/src/sgp4_orbit.cpp" not in files
    assert any(name.rpartition("/")[2].startswith("aerodt_native.") for name in files)
    assert native_files({ROOT / "platform/server/web_dashboard/credentials.py"}) == set()


def test_a_psu_bundle_brings_its_declared_modules_and_imports_in_isolation(tmp_path):
    out = tmp_path / "psu_kit"
    run = subprocess.run([sys.executable, str(TOOL), "--modules", "role_agent_psu", "--out", str(out)],
                         cwd=ROOT, capture_output=True, text=True, timeout=900)
    assert run.returncode == 0, run.stdout + run.stderr
    bundle = json.loads((out / "bundle.json").read_text(encoding="utf-8"))
    # Since the Mission Model left the engine, the PSU no longer drags the day engine along.
    assert {"role_agent_psu", "role_seat", "mission_model"} <= set(bundle["modules"])
    assert "runtime" not in bundle["modules"]
    assert not (out / "engine/simulation/scenario_engine.py").exists()
    assert bundle["import_check"]["failed"] == {}
    assert bundle["import_check"]["modules"] >= 5
    owned = {f["path"] for f in bundle["files"] if f["role"] == "owned"}
    assert "engine/simulation/psu_sequencing.py" in owned
    # Nothing outside the declared modules and their imports is copied.
    assert not (out / "platform/web").exists()
    assert not (out / "intelligence/prediction/uam").exists()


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
    for asset in ["platform/web/domains/workspace_tasks.js", "platform/web/shell/task_directory.js",
                  "platform/web/shell/task_directory.css", "platform/web/dom_builder.js", "platform/web/startup_resources.js",
                  "solutions/aam/integrated_operations/ui/studio_kit.js",
                  "solutions/aam/integrated_operations/ui/comm_studio/entry.js",
                  "solutions/aam/integrated_operations/ui/planning/geography/korea_cities_20260701.json"]:
        assert (out / asset).is_file()
    assert (out / "visualization/web/building_streaming.js").is_file()
