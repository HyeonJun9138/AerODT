"""Serve solution UI beside the common web shell using one module cache."""

import hashlib
import json
import os
from dataclasses import dataclass
from urllib.parse import quote

from starlette.exceptions import HTTPException
from starlette.responses import RedirectResponse

from communication.web.script_addresses import ScriptAddresses
from communication.web.script_bundles import ScriptBundle
from communication.web.visual_static import RevalidatedStaticFiles


# Runtime subsets of the npm distributions pinned by tools/deployment/dashboard/browser_packages.py.
# Check paths and bytes together, once at boot. No directories in a workspace or export are public.
RENDERER_DIGESTS = {
    "cesium/Build/Cesium": "daf0c4630d965a113b5458880ae6b3b3bf460b8e37090759f9400f4d741ae3b5",
    "three/build": "e922debbf3fd835acddb27ad56a045185bfa99306631b2a9754c115d6c46ab1c",
    "three/examples/jsm": "80f595a26b14765ccead0c979886e5a7ff6a09b22400d4c5f1621220177ec41b",
    "mp4-muxer/build": "69e651fac2a28bad5ebb00c3bba5b161047bb658537a217e945659d036a538d7",
}
_CESIUM = "https://cesium.com/downloads/cesiumjs/releases/1.143/Build/Cesium/"
_RENDERERS = (
    (_CESIUM, "cesium-1.143.0", {"cesium/Build/Cesium": ""}),
    ("https://cdn.jsdelivr.net/npm/three@0.180.0/", "three-0.180.0",
     {"three/build": "build/", "three/examples/jsm": "examples/jsm/"}),
    ("https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.1/", "mp4-muxer-5.2.1", {"mp4-muxer/build": "build/"}),
)


def _installed_files(folder, subtree):
    directory = folder / subtree
    permitted = {"cesium/Build/Cesium": {"Assets", "ThirdParty", "Widgets", "Workers", "Cesium.js"},
                 "mp4-muxer/build": {"mp4-muxer.mjs"}}.get(subtree)
    paths = sorted((path.relative_to(directory).as_posix(), path) for path in directory.rglob("*")
                   if (not permitted or path.relative_to(directory).parts[0] in permitted) and path.is_file())
    digest = hashlib.sha256()
    for relative, path in paths:
        if path.resolve() != path.absolute():
            raise ValueError("Browser build contains a link")
        with path.open("rb") as stream:
            stat = os.fstat(stream.fileno())
            digest.update(relative.encode("utf-8") + b"\0" + hashlib.file_digest(stream, "sha256").digest())
        yield relative, path, (str(path), stat.st_mtime_ns, stat.st_size)
    if digest.hexdigest() != RENDERER_DIGESTS[subtree]:
        raise ValueError("Browser build incomplete")


def installed_renderers(folder):
    replacements, files, versions = {}, {}, {}
    for origin, name, roots in _RENDERERS:
        if not all((folder / source).is_dir() for source in roots):
            continue
        prefix = "browser/" + name + "/"
        try:
            # Both three.js trees must be from one release, or both stay on the CDN.
            entries = [(prefix + dest + relative, path, version)
                       for source, dest in roots.items()
                       for relative, path, version in _installed_files(folder, source)]
        except (OSError, ValueError, RuntimeError):
            continue
        replacements[origin] = "/static/" + prefix
        for public, path, version in entries:
            files[public] = path
            versions[os.path.normpath(public)] = version
    return replacements, files, versions


class DashboardScripts(ScriptAddresses):
    def __init__(self, *args, renderers, **kwargs):
        super().__init__(*args, **kwargs)
        self.renderers = renderers

    def page(self, html):
        html = super().page(html)
        for origin, local in self.renderers.items():
            html = html.replace(origin, local)
        if _CESIUM in self.renderers:
            html = html.replace('data-cesium-root=""', f'data-cesium-root="{self.renderers[_CESIUM]}"', 1)
            html = html.replace('<link rel="preconnect" href="https://cesium.com">', '')
        return html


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
    # StaticFiles checks resolved filenames. Use that same spelling when the
    # launcher came through a relative path or differently cased Windows folder.
    root = root.resolve()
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
    renderers, installed, versions = installed_renderers(root / "data/workspace/build/browser_packages")
    web_files = RevalidatedStaticFiles(directory=web, check_dir=False, cache_bytes=cache_bytes, bundle=bundle,
                                       mounted_directories=directories, mounted_files={**files, **installed},
                                       pinned_versions=versions)
    app.mount("/static", LegacySolutionAssets(web_files, routes), name="static")
    # CSS assets and worker imports use filesystem-relative paths. Main-realm
    # imports are normalized to /static by the dashboard import map.
    app.mount("/platform/web", LegacySolutionAssets(web_files, routes), name="web_resources")
    app.mount("/solutions", SolutionAssets(web_files, routes), name="solution_resources")
    # /static comes first: it is the address the import map gives the files of /platform/web.
    scripts = DashboardScripts(
        {"/static": web, "/platform/web": web, "/visualization": root / "visualization/web",
         "/communication": root / "communication/browser", **{route.current: root / route.current[1:] for route in routes if not route.file}},
        {route.current: root / route.current[1:] for route in routes if route.file}, bundle=bundle, renderers=renderers)
    if bundle:
        # Read each version once at startup, before concurrent first visits.
        # Later requests still check for edits and missing chunks.
        scripts.addresses()
    return scripts
