"""Reuse the dashboard's pinned browser engine from installed portable maps."""
import json
from pathlib import Path

from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles


def mount_comm_map_assets(app, workspace, configured=None):
    fallback = "https://cesium.com/downloads/cesiumjs/releases/1.143/Build/Cesium/"
    candidates = [Path(configured)] if configured else sorted((workspace / "exports").glob("*/viewer/vendor/cesium"))
    for directory in candidates:
        try:
            provenance = json.loads((directory / "provenance.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        folders = ("Assets", "ThirdParty", "Widgets", "Workers")
        if (provenance.get("name") != "cesium" or provenance.get("version") != "1.143.0"
                or not (directory / "Cesium.js").is_file()
                or not all((directory / folder).is_dir() for folder in folders)):
            continue
        prefix = "/comm-cesium/"
        for folder in folders:
            app.mount(prefix + folder, StaticFiles(directory=directory / folder), name="comm-cesium-" + folder)

        @app.get(prefix + "Cesium.js", include_in_schema=False)
        async def engine_script():
            return FileResponse(directory / "Cesium.js", media_type="application/javascript")

        return prefix
    return fallback
