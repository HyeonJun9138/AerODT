"""Serve the pinned optical receiver modules from an installed workspace."""
from fastapi import HTTPException
from fastapi.responses import FileResponse, RedirectResponse


def add_camera_renderer(router, directory, spec, route="camera-renderer"):
    url = "/" + route + "/" + spec["version"] + "/{asset:path}"

    @router.get(url, include_in_schema=False)
    def camera_renderer_asset(asset: str):
        if asset not in spec["files"]:
            raise HTTPException(404)
        file = directory / asset
        if not file.is_file():
            if not spec.get("cdn"):
                raise HTTPException(404)
            return RedirectResponse(spec["cdn"] + asset, headers={"Cache-Control": "no-store"})
        media = {".js": "text/javascript", ".wasm": "application/wasm"}.get(file.suffix, "text/plain")
        return FileResponse(file, media_type=media, headers={"Cache-Control": "public, max-age=31536000, immutable"})
