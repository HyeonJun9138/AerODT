from pathlib import Path

import pytest

from data.simulation import workspace_seed
from data.simulation.workspace_seed import seed_simulation_workspace, simulation_workspace


def test_seed_installs_missing_inputs_and_preserves_operator_files(tmp_path):
    seed = tmp_path / "seed"
    workspace = tmp_path / "workspace"
    (seed / "examples").mkdir(parents=True)
    (seed / "vertiports.json").write_text('{"vertiports": []}', encoding="utf-8")
    (seed / "routes.json").write_text('{"nodes": [], "links": []}', encoding="utf-8")
    (seed / "examples/fpl_all.csv").write_text("flight_plan_id\nFPL1\n", encoding="utf-8")

    installed = seed_simulation_workspace(workspace, seed)

    assert installed == ["vertiports.json", "routes.json", "examples/fpl_all.csv"]
    routes = workspace / "simulation/routes.json"
    routes.write_text("operator edit", encoding="utf-8")
    assert seed_simulation_workspace(workspace, seed) == []
    assert routes.read_text(encoding="utf-8") == "operator edit"


@pytest.mark.parametrize("blocked", [2, 100])
def test_private_seed_retries_brief_windows_lock_without_partial_publish(tmp_path, monkeypatch, blocked):
    source = tmp_path / "simulation/routes.json"
    source.parent.mkdir()
    source.write_bytes(b"original")
    key = "a" * 32
    target = tmp_path / "sessions" / key
    rename = Path.rename
    attempts = []
    delays = []

    def locked(seed, destination):
        assert not target.exists()
        attempts.append(seed)
        if len(attempts) <= blocked:
            error = PermissionError("directory still in use")
            error.winerror = 5
            raise error
        return rename(seed, destination)

    monkeypatch.setattr(Path, "rename", locked)
    monkeypatch.setattr(workspace_seed, "sleep", delays.append)
    if blocked == 2:
        assert simulation_workspace(tmp_path, key) == target
        assert (target / "simulation/routes.json").read_bytes() == b"original"
        assert len(attempts) == 3 and len(set(attempts)) == 1
    else:
        with pytest.raises(PermissionError):
            simulation_workspace(tmp_path, key)
        assert not list(target.parent.iterdir())
    assert 0 < sum(delays) <= 1
