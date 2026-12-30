"""Serve solution UI beside the common web shell using one module cache."""

import json
import os
from dataclasses import dataclass
from urllib.parse import quote

from starlette.exceptions import HTTPException
from starlette.responses import RedirectResponse

from communication.web.script_addresses import ScriptAddresses
from communication.web.script_bundles import ScriptBundle
from communication.web.visual_static import RevalidatedStaticFiles


@dataclass(frozen=True)
class AssetRoute:
    previous: str
    current: str
    file: bool
    previous_entries: tuple[str, ...] = ()

    def suffix(self, path, prefix):
        if self.file:
            return "" if path == prefix else None
        if path.startswith(prefix + "/"):
            return path[len(prefix):]
        return None


class SolutionAssets:
    def __init__(self, files, routes):
        self.files = files
        self.routes = routes

    async def __call__(self, scope, receive, send):
        path = self.files.get_path(scope)
        public = "/solutions/" + path.replace("\\", "/")
        if not any(route.suffix(public, route.current) is not None for route in self.routes):
            raise HTTPException(404)
        response = await self.files.get_response(os.path.join("solutions", path), scope)
        await response(scope, receive, send)


class LegacySolutionAssets:
    """Redirect old files so relative imports use the new module's URL."""

    def __init__(self, files, routes):
        self.files = files
        self.routes = routes
        # Exact historical URL names only. Never search or expose other files.
        self.entries = {
            "/static/" + name.rsplit("/", 1)[-1]: route.current + "/" + name
            for route in routes for name in route.previous_entries
        }

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["method"] in ("GET", "HEAD"):
            path = "/static/" + self.files.get_path(scope).replace("\\", "/")
            destination = self.entries.get(path)
            if not destination and path.startswith(("/static/domains/", "/static/library/")):
                for route in self.routes:
                    suffix = route.suffix(path, route.previous)
                    if suffix is not None:
                        destination = route.current + suffix
                        break
            if destination:
                address = quote(destination, safe="/")
                query = scope["query_string"]
                if query:
                    address += "?" + query.decode("ascii")
                response = RedirectResponse(address, headers={"Cache-Control": "no-cache"})
                await response(scope, receive, send)
                return
        await self.files(scope, receive, send)


def mount_solution_assets(app, root, cache_bytes):
    web = root / "platform/web"
    raw_routes = json.loads((web / "solution_asset_paths.json").read_text(encoding="utf-8"))
    routes = [
        AssetRoute(route["previous"], route["current"], route["file"], tuple(route.get("previous_entries", ())))
        for route in raw_routes
    ]
    # Only solution UI and the named Cinema export module are public. This
    # excludes profiles, Python models and private server data.
    directories = {route.current[1:]: root / route.current[1:] for route in routes if not route.file}
    files = {route.current[1:]: root / route.current[1:] for route in routes if route.file}
    bundle = ScriptBundle.load(root / "data/workspace/build/web_modules/public")
    web_files = RevalidatedStaticFiles(directory=web, check_dir=False, cache_bytes=cache_bytes, bundle=bundle,
                                       mounted_directories=directories, mounted_files=files)
    app.mount("/static", LegacySolutionAssets(web_files, routes), name="static")
    # CSS assets and worker imports use filesystem-relative paths. Main-realm
    # imports are normalized to /static by the dashboard import map.
    app.mount("/platform/web", LegacySolutionAssets(web_files, routes), name="web_resources")
    app.mount("/solutions", SolutionAssets(web_files, routes), name="solution_resources")
    # /static comes first: it is the address the import map gives the files of /platform/web.
    scripts = ScriptAddresses(
        {"/static": web, "/platform/web": web, "/visualization": root / "visualization/web",
         "/communication": root / "communication/browser", **{route.current: root / route.current[1:] for route in routes if not route.file}},
        {route.current: root / route.current[1:] for route in routes if route.file}, bundle=bundle)
    if bundle:
        # Read each version once at startup, before concurrent first visits.
        # Later requests still check for edits and missing chunks.
        scripts.addresses()
    return scripts
