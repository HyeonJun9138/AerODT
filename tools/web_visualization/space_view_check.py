"""Isolated loopback check of the satellite view's Earth and sky, without live collectors.

python -m tools.web_visualization.space_view_check [--port 18861]

Open http://127.0.0.1:18861/#/satellite/satellite_observation for the real
dashboard with artificial satellites only (no CelesTrak, OpenSky or weather
requests), or /space-sky-check to compare the star sky box with Cesium's own
Tycho-2 sky. The space images come from build_space_assets.py.
"""
import argparse
from pathlib import Path

import uvicorn
from fastapi.responses import FileResponse

import sys
_ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(_ROOT), str(_ROOT / "platform")]

from server.web_dashboard.application import SourceBinding, create_app
from server.web_dashboard.fixture_source import SatelliteFixture
from server.web_dashboard.launcher import prepare_config


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--port", type=int, default=18861)
    parser.add_argument("--satellites", type=int, default=600)
    args = parser.parse_args(argv)
    root = Path(__file__).resolve().parents[2]
    work = root / "data/workspace/visualization_checks/space_view"
    config = prepare_config(root, args.port, "127.0.0.1")
    config.update(workspace_directory=str(work), cache_directory=str(work / "cache"),
                  celestrak_enabled=False, opensky_enabled=False, airspace_enabled=False)
    config.pop("saved_satellites", None)
    fixture = SatelliteFixture(count=args.satellites)
    app = create_app(config, sources=[SourceBinding("fixture_satellites", "celestrak_gp", fixture.fetch, 7200,
                                                    provenance="fixture")])

    @app.get("/space-sky-check", include_in_schema=False)
    async def sky_check():
        return FileResponse(Path(__file__).with_name("space_sky_check.html"), headers={"Cache-Control": "no-store"})

    uvicorn.run(app, host="127.0.0.1", port=args.port, access_log=False)


if __name__ == "__main__":
    main()
