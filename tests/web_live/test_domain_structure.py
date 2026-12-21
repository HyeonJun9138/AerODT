import importlib
import json
from pathlib import Path

from fastapi.testclient import TestClient

from server.web_dashboard.application import create_app, load_config


ROOT = Path(__file__).resolve().parents[2]


def test_live_twin_domains_do_not_import_each_other():
    domains = ROOT / "engine/live_twin/domains"
    for owner in ("aircraft", "satellite", "uam"):
        text = "\n".join(path.read_text(encoding="utf-8") for path in (domains / owner).glob("*.py"))
        for other in {"aircraft", "satellite", "uam"} - {owner}:
            assert f"engine.live_twin.domains.{other}" not in text


def test_modules_load_directly_from_their_owner():
    import platform
    assert platform.system()
    names = (
        "engine.live_twin.domains.aircraft.model_setup",
        "engine.live_twin.domains.satellite.visibility",
        "engine.live_twin.domains.uam.sensor_fusion",
        "engine.live_twin.composition.state_synchronization",
        "server.web_dashboard.domains.uam.input.physical_input",
        "server.web_dashboard.domains.uam.operations.operations_rehearsal",
        "intelligence.prediction.uam.uam_prediction",
        "intelligence.prediction.uam.risk_prediction",
        "communication.web.domains.uam.manual_routes",
        "communication.web.domains.uam.scenario_routes",
        "communication.external.aircraft.opensky_source",
        "communication.external.satellite.celestrak_source",
    )
    for name in names:
        module = importlib.import_module(name)
        base = ROOT / "platform" if name.startswith("server.") else ROOT
        assert module.__name__ == name
        assert Path(module.__file__).resolve() == base.joinpath(*name.split(".")).with_suffix(".py")


def test_default_settings_merge_disjoint_platform_and_domain_documents():
    directory = ROOT / "configs/web_dashboard"
    manifest = json.loads((directory / "default.json").read_text(encoding="utf-8"))
    assert manifest["includes"] == ["platform.json", "domains/satellite.json", "domains/uam.json"]
    documents = [json.loads((directory / relative).read_text(encoding="utf-8")) for relative in manifest["includes"]]
    keys = [set(document) for document in documents]
    assert not (keys[0] & keys[1] or keys[0] & keys[2] or keys[1] & keys[2])
    expected = {}
    for document in documents:
        expected.update(document)
    assert load_config() == expected


def test_server_and_live_modules_have_no_redirect_files():
    for folder in ("communication/web", "communication/external", "engine/live_twin",
                   "platform/server/web_dashboard", "intelligence/prediction"):
        for source in (ROOT / folder).rglob("*.py"):
            assert "sys.modules[__name__]" not in source.read_text(encoding="utf-8"), source


def test_separated_workspaces_are_not_mounted(tmp_path):
    config = load_config()
    config.update(workspace_directory=str(tmp_path), cache_directory=str(tmp_path / "cache"),
                  tile_cache_directory=str(tmp_path / "tiles"), fixture_mode=True,
                  buildings_enabled=False, celestrak_enabled=False, opensky_enabled=False)
    app = create_app(config, sources=[])
    with TestClient(app) as client:
        assert client.get("/api/v1/solutions").status_code == 200
        for path in ("/api/mumt/catalog", "/api/mumt/run", "/api/mumt/air",
                     "/static/domains/mumt/planning/mumt_planning_studio.js",
                     "/static/shell/branding/domains/mumt.webp"):
            assert client.get(path).status_code == 404, path
        assert not hasattr(app.state, "mumt_session")
        assert not hasattr(app.state, "mumt_air_session")
    assert not (tmp_path / "mumt").exists()
