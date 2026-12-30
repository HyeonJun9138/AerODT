"""GET /api/v1/solutions: what the home screen is told about each solution."""
import json
import re
import sys
from fnmatch import fnmatch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from communication.web.solution_routes import create_solution_router  # noqa: E402
from solutions import registry  # noqa: E402


def test_runtime_catalog_still_requires_actual_code_and_assets(tmp_path):
    declaration = dict(schema_version=1, module="demo", label="Example", owns=[
        "tests/test_demo.py", "docs/manual.md",
        "tools/build.py", "platform/server/example.py", "data/simulation/test.json",
    ])
    (tmp_path / "demo.module.json").write_text(json.dumps(declaration), encoding="utf-8")
    runtime = lambda: registry.load_modules(tmp_path, tmp_path, runtime_only=True)["demo"]
    assert runtime().missing == ("platform/server/example.py", "data/simulation/test.json")
    for name in runtime().missing:
        (tmp_path / name).parent.mkdir(parents=True)
        (tmp_path / name).touch()
    assert runtime().installed
    assert not registry.load_modules(tmp_path, tmp_path)["demo"].installed


def test_the_server_image_holds_every_module(tmp_path):
    """In an empty folder everything a module needs at run time is missing: exactly that has to be copied into the image."""
    deployment = ROOT / "tools/deployment/dashboard"
    text = (deployment / "Dockerfile").read_text(encoding="utf-8")
    copied = [source for line in re.findall(r"^COPY (?!--from)(.+)$", text.split(" AS dashboard\n")[1], re.M) for source in line.split()[:-1]]
    rules = [line for line in (deployment / "Dockerfile.dockerignore").read_text(encoding="utf-8").splitlines()
             if line not in ("", "**") and not line.startswith("#")]
    sent = [rule[1:].removesuffix("**") for rule in rules if rule.startswith("!")]
    kept_back = [rule.removeprefix("**/").removesuffix("/") for rule in rules if rule.startswith("**/")]
    needed = {(name, path) for name, module in registry.load_modules(tmp_path, runtime_only=True).items() for path in module.missing}
    assert len(needed) > 500
    for places in (copied, sent):  # a folder is there as soon as one of its files is
        assert not sorted((name, path) for name, path in needed if not any(
            path == place or place.startswith(path + "/") or (place.endswith("/") and f"{path}/".startswith(place)) for place in places))
    assert not sorted((name, path) for name, path in needed
                      if any(fnmatch(part, pattern) for part in path.split("/") for pattern in kept_back))


# Work surfaces the browser shell knows how to open (shell/stage_rail.js).
SURFACES = {"environment", "simulation", "stakeholders", "prediction", "analysis", "live", "library", "vertiport", "routes", "infrastructure", "psu", "operations", "operations_watch", "link_test", "operational_twin", "live_sources", "landing_assist", "vehicle_monitor", "vehicle_vdt", "orbit_design", "sdc_operations", "sdc_hybrid", "sdc_sync", "isdc_concept", "odt_scenario", "drone_flight", "drone_conventional", "drone_reality_view", "model_gallery",
            "flight_design", "flight_plan", "flight_records", "operations_flight"}
STATES = {"ready", "needs_link", "not_installed", "planned"}
# An item may also be locked: the feature exists but is being reshaped for that solution.
ITEM_STATES = STATES | {"locked"}


def test_profile_groups_preserve_existing_selector_and_storage_ids():
    expected = {
        "aam": {("uam", "design_analysis"), ("uam", "flight_design"), ("uam", "flight_map"),
                ("uam", "flight_lab"), ("uam", "flight_test_twin"),
                ("uam", "learning_lab"), ("uam", "operations_twin"), ("drone", "flight_sim"),
                ("drone", "ai_labs"), ("library", "uam"), ("library", "drone")},
        "satellite": {("satellite", "orbit_sim"), ("satellite", "satellite_observation"),
                      ("satellite", "satellite_twin"), ("library", "satellite")},
        "cinema": {("library", "cinema")},
    }
    groups = {group: set() for group in expected}
    for path, spec in zip(registry.solution_paths(), registry.load_solutions(), strict=True):
        group = path.parents[2].name
        key = spec["domain"], spec["solution"]
        groups[group].add(key)
        assert registry.find_solution("/".join(key)) == (path, spec)
        assert registry.find_solution(f"{group}/{key[1]}") == (path, spec)
    assert groups == expected


def test_every_solution_has_a_known_state_and_openable_items():
    body = registry.describe()
    assert body["schema_version"] == 1
    ids = [(s["domain"], s["id"]) for s in body["solutions"]]
    assert ("uam", "design_analysis") in ids and ("satellite", "satellite_observation") in ids
    for solution in body["solutions"]:
        assert solution["state"] in STATES
        assert solution["label"] and solution["stages"]
        for stage in solution["stages"]:
            for item in stage["items"]:
                assert item["state"] in ITEM_STATES
                assert item.get("opens") in SURFACES | {"flight_lab", None}
                if item["state"] == "planned":
                    assert item.get("line") or item.get("opens"), f"planned item {item['id']} says nothing"


def test_this_tree_offers_opssim_and_the_two_twins_and_marks_the_learning_lab_as_planned():
    states = {s["id"]: s["state"] for s in registry.describe()["solutions"]}
    assert states["design_analysis"] == "ready"
    twin = next(s for s in registry.describe()["solutions"] if s["id"] == "flight_test_twin")
    assert twin["state"] == "ready" and twin["default_mode"] == "vdt"
    assert next(item for stage in twin["stages"] for item in stage["items"] if item["id"] == "vdt")["opens"] == "vehicle_vdt"
    assert states["operations_twin"] == "needs_link"
    assert states["learning_lab"] == "planned"


def test_drone_has_separate_multirotor_and_runway_entries():
    drone = next(item for item in registry.describe()["solutions"] if item["domain"] == "drone")
    assert (drone["id"], drone["state"], drone["entry"]) == ("flight_sim", "ready", "modes")
    modes = [item for stage in drone["stages"] for item in stage["items"]]
    assert [(item["id"], item["label"], item["opens"], item["state"]) for item in modes] == [
        ("fly", "Multi-Rotor Sim", "drone_flight", "ready"),
        ("conventional", "Conventional Sim", "drone_conventional", "ready"),
    ]


def test_drone_ai_labs_opens_the_reality_view():
    solution = next(s for s in registry.describe()["solutions"] if (s["domain"], s["id"]) == ("drone", "ai_labs"))
    assert (solution["label"], solution["entry"], solution["state"]) == ("AI Labs", "modes", "ready")
    [item] = solution["stages"][0]["items"]
    assert (item["id"], item["opens"], item["state"]) == ("reality_view", "drone_reality_view", "ready")


def test_cinema_is_installed_alongside_the_legacy_collection_entries():
    solutions = registry.describe()["solutions"]
    homes = {}
    for solution in solutions:
        homes.setdefault(solution["home_domain"], []).append(solution)
    assert set(homes) == {"uam", "drone", "satellite", "cinema", "flight_design", "flight_lab"}
    [lab] = homes.pop("flight_lab")
    assert (lab["domain"], lab["entry"], lab["state"], lab["default_mode"]) == ("uam", "modes", "ready", "tunnel")
    assert [(item["id"], item["opens"], item["state"]) for item in lab["stages"][0]["items"]] == [
        ("tunnel", "flight_lab", "ready"), ("thrust", "flight_lab", "ready")]
    [design] = homes.pop("flight_design")
    assert (design["domain"], design["entry"], design["state"], design["default_mode"]) == ("uam", "modes", "ready", "shape")
    assert [(item["id"], item["opens"], item["state"]) for item in design["stages"][0]["items"]] == [
        (step, "flight_design", "ready") for step in ("shape", "model", "control", "check")]
    planned = next(s for s in homes["drone"] if s["id"] == "flight_map")
    assert (planned["domain"], planned["entry"], planned["state"], planned["default_mode"]) == ("uam", "modes", "ready", "plan")
    assert [(item["id"], item["opens"], item["state"]) for item in planned["stages"][0]["items"]] == [
        ("plan", "flight_plan", "ready"), ("records", "flight_records", "ready"), ("flight", "operations_flight", "ready")]
    [cinema] = homes.pop("cinema")
    assert (cinema["domain"], cinema["entry"], cinema["state"]) == ("library", "studio", "ready")
    assert cinema["stages"][0]["items"][0]["opens"] == "model_gallery"
    flight = next(s for s in solutions if (s["domain"], s["id"]) == ("drone", "flight_sim"))
    assert flight["home_domain"] == "drone"
    for home, listed in homes.items():
        libraries = [s for s in listed if s["domain"] == "library"]
        assert [s["id"] for s in libraries] == [home]
        [library] = libraries
        assert (library["label"], library["entry"], library["state"]) == ("Library", "studio", "ready")
        assert max(s["order"] for s in listed) == library["order"]
        [item] = [item for stage in library["stages"] for item in stage["items"]]
        assert item["opens"] == "model_gallery" and item["groups"]
    index = json.loads((ROOT / "models/visual_assets/gallery_index.json").read_text(encoding="utf-8"))
    named = {group for s in solutions if s["domain"] == "library" for stage in s["stages"] for item in stage["items"]
             for group in item["groups"]}
    # The standalone NASA Global Hawk remains catalogued, outside the home collections.
    assert named == {"uam", "drone", "aircraft", "satellite", "people", "facility"}
    assert set(index["groups"]) == named | {"military"}
    assert [a["id"] for a in index["assets"] if a["group"] not in named] == ["global_hawk"]


def test_opssim_starts_with_a_choice_of_mode_and_only_built_modes_open():
    solutions = {s["id"]: s for s in registry.describe()["solutions"]}
    solution = solutions["design_analysis"]
    assert solution["label"] == "OpsSim" and solution["entry"] == "modes"
    items = {item["id"]: item for stage in solution["stages"] for item in stage["items"]}
    assert [items[key]["label"] for key in ("vertiport", "routes")] == ["VertiSim", "TrafficSim"]
    assert items["vertiport"]["state"] == "ready" and items["vertiport"]["opens"] == "vertiport"
    assert all(item["line"] for item in items.values()), "every mode card says what it is for"
    assert items["infrastructure"]["label"] == "CommSim" and items["infrastructure"]["opens"] == "infrastructure"
    assert items["operations_watch"]["state"] == "ready" and items["operations_watch"]["opens"] == "operations_watch"
    assert items["operations"]["state"] == "ready" and items["operations"]["opens"] == "operations"
    assert all(item["state"] == "ready" for item in items.values())
    assert solutions["learning_lab"]["entry"] == "planned"
    assert solutions["satellite_observation"]["entry"] == "workspace"


def test_vehicletwin_opens_the_model_configuration_with_its_link_settings_and_monitor_available():
    solutions = {s["id"]: s for s in registry.describe()["solutions"]}
    solution = solutions["flight_test_twin"]
    assert solution["label"] == "VehicleTwin" and solution["entry"] == "modes"
    items = {item["id"]: item for stage in solution["stages"] for item in stage["items"]}
    assert items["link_test"]["state"] == "ready" and items["link_test"]["opens"] == "link_test"
    assert items["link_test"]["label"] == "동기화 설정" and items["link_test"]["module"] == "twinning"
    assert items["monitor"]["state"] == "ready" and items["monitor"]["opens"] == "vehicle_monitor"
    assert items["monitor"]["label"] == "실시간 모니터링"
    # The rest is not built yet: shown, and not opened.
    assert {key: items[key]["state"] for key in ("residual", "history")} == {"residual": "planned", "history": "planned"}
    assert [key for key, item in items.items() if item["state"] == "ready"] == ["vdt", "link_test", "monitor"]
    assert all(item["line"] for item in items.values()), "every mode card says what it is for"


def test_operationaltwin_offers_only_what_exists_its_link_and_twinning():
    solutions = {s["id"]: s for s in registry.describe()["solutions"]}
    solution = solutions["operations_twin"]
    assert solution["label"] == "OperationalTwin" and solution["entry"] == "modes"
    items = [item for stage in solution["stages"] for item in stage["items"]]
    assert [(item["id"], item["opens"], item["module"], item["state"]) for item in items] == [
        ("twinning", "operational_twin", "twinning", "ready"),
        ("landing_assist", "landing_assist", "landing_assist", "ready"),
        ("sources", "live_sources", "twinning", "ready")]
    assert all(item["line"] for item in items)


def test_a_module_left_out_of_an_installation_is_missing_not_planned(tmp_path):
    # An installation handed only the evaluation module's files.
    evaluation = json.loads((ROOT / "platform/modules/evaluation.module.json").read_text(encoding="utf-8"))
    for owned in evaluation["owns"]:
        (tmp_path / owned).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / owned).write_text("", encoding="utf-8")
    modules = registry.load_modules(root=tmp_path)
    assert modules["evaluation"].state == "installed"
    assert modules["role_agent_psu"].state == "missing"
    assert modules["policy_learning"].state == "planned"


def test_the_route_reads_without_changing_anything():
    app = FastAPI()
    app.include_router(create_solution_router(registry.describe))
    with TestClient(app) as client:
        response = client.get("/api/v1/solutions")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert {s["id"] for s in response.json()["solutions"]} >= {"design_analysis", "learning_lab"}
    assert client.post("/api/v1/solutions").status_code == 405


def test_a_broken_manifest_is_reported_not_hidden():
    def broken():
        raise ValueError("unsupported manifest schema")
    app = FastAPI()
    app.include_router(create_solution_router(broken))
    with TestClient(app) as client:
        response = client.get("/api/v1/solutions")
    assert response.status_code == 503
    assert "솔루션 명세" in response.json()["message"]


def test_retired_collection_and_modules_are_absent_from_the_installed_catalog():
    catalog = registry.describe()
    for solution in catalog["solutions"]:
        assert "mumt" not in (solution["id"], solution["domain"], solution["home_domain"])
        assert solution["id"] not in ("mission_sim", "air_teaming")
    assert all(not name.startswith("mumt") for name in registry.load_modules())
