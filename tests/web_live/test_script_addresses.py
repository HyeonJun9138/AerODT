"""Scripts under addresses that name their content: kept for good, and never an old one."""
import asyncio
import hashlib
import json
import os
import re
from pathlib import Path

import httpx
from fastapi import FastAPI
from starlette.applications import Starlette
from starlette.routing import Mount

from communication.web.script_addresses import KEPT, ScriptAddresses
from communication.web.visual_static import RevalidatedStaticFiles

ROOT = Path(__file__).resolve().parents[2]
PAGE = ('<script type="importmap">{"imports":{"/platform/web/":"/static/","three":"https://cdn.test/three.js"}}</script>'
        '<link rel="modulepreload" href="/static/app.js"><link rel="stylesheet" href="/static/app.css?v=1">'
        '<script type="module" id="entry" src="/static/shell/notice.js"></script><script src="/static/plain.js"></script>')


def _folder(tmp_path):
    web = tmp_path / "web"
    (web / "shell").mkdir(parents=True)
    (web / "app.js").write_text("import './shell/notice.js';")
    (web / "shell/notice.js").write_text("export const n = 1;")
    (web / "app.css").write_text("a{}")
    return web


def _map(page):
    return json.loads(re.search(r'<script type="importmap">(.*?)</script>', page)[1])["imports"]


def _ask(files, work):
    async def run():
        app = Starlette(routes=[Mount("/static", app=files)])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            await work(client)
    asyncio.run(run())


def test_installed_renderer_is_atomic_versioned_and_confined(tmp_path, monkeypatch):
    from server.web_dashboard import solution_assets as assets
    path = tmp_path / "data/workspace/build/browser_packages/cesium/Build/Cesium"
    content = {"Cesium.js": b"/* verified */" * 24000, "Widgets/widgets.css": b"css",
               "Workers/transfer.js": b"worker", "ThirdParty/code.wasm": b"code", "Assets/Sky.jpg": b"sky"}
    h = hashlib.sha256()
    for key, body in sorted(content.items()):
        file = path / key
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_bytes(body)
        h.update(key.encode() + b"\0" + hashlib.sha256(body).digest())
    (path / "private.txt").write_bytes(b"must remain private")
    prefix = "/static/browser/cesium-1.143.0/"
    original = (ROOT / "platform/web/index.html").read_text(encoding="utf-8")
    app, scripts, *_ = _built_page(tmp_path)
    assert prefix not in scripts.page(original), "unverified local files must not be offered"
    monkeypatch.setitem(assets.RENDERER_DIGESTS, "cesium/Build/Cesium", h.hexdigest())
    app = FastAPI()
    scripts = assets.mount_solution_assets(app, tmp_path, 4 << 20)
    page = scripts.page(original)
    assert f'data-cesium-root="{prefix}"' in page
    assert f'href="{prefix}Cesium.js"' in page and f'href="{prefix}Widgets/widgets.css"' in page
    assert f'src="{prefix}Assets/Images/ion-credit.png"' in page
    assert "https://cesium.com/downloads/" not in page
    assert 'href="https://cesium.com"' not in page
    assert "https://cdn.jsdelivr.net/npm/three@" in page

    async def check():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for name, wanted in content.items():
                answer = await client.get(prefix + name)
                assert answer.status_code == 200 and answer.content == wanted
                assert answer.headers["cache-control"] == KEPT
                if name == 'Cesium.js':
                    assert answer.headers.get('content-encoding') == 'gzip'
            for name in ("private.txt", "package.json", "provenance.json", "..%2fprivate.txt"):
                assert (await client.get(prefix + name)).status_code == 404
            (path / "Cesium.js").write_bytes(b"changed after launch")
            assert (await client.get(prefix + "Cesium.js")).status_code == 404
    asyncio.run(check())
    assert prefix not in assets.mount_solution_assets(FastAPI(), tmp_path, 1 << 20).page(original)
    (path / "Cesium.js").write_bytes(content["Cesium.js"])
    (path / "Workers/transfer.js").unlink()
    assert prefix not in assets.mount_solution_assets(FastAPI(), tmp_path, 1 << 20).page(original)


def test_local_film_encoder_is_importable_even_without_a_system_mjs_type(tmp_path, monkeypatch):
    """Windows MIME associations cannot decide whether a verified ES module runs."""
    import mimetypes
    from server.web_dashboard import solution_assets as assets

    _built_page(tmp_path)
    source = tmp_path / "data/workspace/build/browser_packages/mp4-muxer/build/mp4-muxer.mjs"
    source.parent.mkdir(parents=True)
    code = b"export class Muxer {}\n" + b"/* encoder */" * 200
    source.write_bytes(code)
    digest = hashlib.sha256(source.name.encode() + b"\0" + hashlib.sha256(code).digest())
    monkeypatch.setitem(assets.RENDERER_DIGESTS, "mp4-muxer/build", digest.hexdigest())
    monkeypatch.setattr(mimetypes, "guess_type", lambda *a, **kw: ("text/plain", None))
    monkeypatch.setattr(mimetypes, "guess_file_type", mimetypes.guess_type, raising=False)
    app = FastAPI()
    scripts = assets.mount_solution_assets(app, tmp_path, 2 << 20)
    page = scripts.page((ROOT / "platform/web/index.html").read_text(encoding="utf-8"))
    address = _map(page)["mp4-muxer"]
    assert address == "/static/browser/mp4-muxer-5.2.1/build/mp4-muxer.mjs"

    async def check():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for encoding in ("identity", "gzip"):
                result = await client.get(address, headers={"Accept-Encoding": encoding})
                assert result.status_code == 200 and result.content == code
                assert result.headers["content-type"].split(";")[0] == "text/javascript"
                assert result.headers["cache-control"] == KEPT
                assert result.headers.get("content-encoding", "identity") == encoding
            head = await client.head(address)
            assert head.status_code == 200 and head.headers["content-type"].split(";")[0] == "text/javascript"
            assert (await client.get(address, headers={"If-None-Match": head.headers["etag"]})).status_code == 304
    asyncio.run(check())


def _built_page(tmp_path):
    from server.web_dashboard.solution_assets import mount_solution_assets
    web = _folder(tmp_path / "platform")
    (web / "solution_asset_paths.json").write_text("[]")
    folder = tmp_path / "data/workspace/build/web_modules/public"
    folder.mkdir(parents=True)
    (folder / "app-a1b2c3d4.js").write_text("import './part-B_h7T9g3.js';" + "/* packed */" * 25000)
    (folder / "part-B_h7T9g3.js").write_text("export const n = 1;")
    (folder / "unpublished.js").write_text("hidden")
    manifest = {
        "format": 1, "entries": {"/static/app.js": "app-a1b2c3d4.js"},
        "sources": {"/static/" + name: hashlib.sha256((web / name).read_bytes()).hexdigest()
                    for name in ("app.js", "shell/notice.js")},
        "files": {name: hashlib.sha256((folder / name).read_bytes()).hexdigest()
                  for name in ("app-a1b2c3d4.js", "part-B_h7T9g3.js")},
    }
    (folder / "manifest.json").write_text(json.dumps(manifest))
    app = FastAPI()
    return app, mount_solution_assets(app, tmp_path, 2 << 20), folder, web, manifest


def test_ready_bundles_cover_aliases_and_preloads_but_only_publish_the_listed_js(tmp_path):
    # StaticFiles returns a canonical path. The launcher's spelling can include
    # ".." or, on Windows, a different case for the same parent.
    (tmp_path / "launcher").mkdir()
    app, scripts, folder, _, _ = _built_page(tmp_path / "launcher" / "..")
    page = scripts.page(PAGE)
    entry = "/static/bundles/app-a1b2c3d4.js"
    assert _map(page)["/static/app.js"] == _map(page)["/platform/web/app.js"] == entry
    assert f'<link rel="modulepreload" href="{entry}">' in page
    assert _map(page)["/static/shell/notice.js"].startswith("/static/shell/notice.js?h=")
    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for name in ("app-a1b2c3d4.js", "part-B_h7T9g3.js"):
                answer = await client.get("/static/bundles/" + name, headers={"Accept-Encoding": "gzip"})
                assert answer.status_code == 200 and answer.headers["cache-control"] == KEPT
                assert answer.content == (folder / name).read_bytes()
                if name.startswith("app"):
                    assert answer.headers["content-encoding"] == "gzip"
            for name in ("manifest.json", "unpublished.js", "part-legacy.js"):
                assert (await client.get("/static/bundles/" + name)).status_code == 404
    asyncio.run(run())


def test_bundle_and_source_addresses_share_a_single_read_of_each_file_version(tmp_path, monkeypatch):
    import builtins
    read = []
    original = builtins.open
    def counting(path, *args, **kwargs):
        if isinstance(path, (str, os.PathLike)) and Path(path).name in ("app.js", "notice.js"):
            read.append(Path(path).name)
        return original(path, *args, **kwargs)
    monkeypatch.setattr(builtins, "open", counting)
    _, scripts, _, web, _ = _built_page(tmp_path)
    assert sorted(read) == ["app.js", "notice.js"], "the first visitor need not wait for the initial scan"
    assert "/static/bundles/" in scripts.page(PAGE)
    scripts.page(PAGE)
    assert sorted(read) == ["app.js", "notice.js"]
    (web / "shell/notice.js").write_text("export const n = 2027;")
    assert "/static/bundles/" not in scripts.page(PAGE)
    assert "/static/bundles/" not in scripts.page(PAGE)
    assert sorted(read) == ["app.js", "notice.js", "notice.js"]


def test_edits_or_missing_chunks_revert_the_entire_page_to_source_modules(tmp_path):
    _, scripts, folder, web, _ = _built_page(tmp_path)
    original = scripts.page(PAGE)
    assert "/static/bundles/" in original
    code = web / "shell/notice.js"
    before = code.read_bytes()
    code.write_text("export const n = 2027;")
    assert "/static/bundles/" not in scripts.page(PAGE)
    code.write_bytes(before)
    assert scripts.page(PAGE) == original
    chunk = folder / "part-B_h7T9g3.js"
    chunk.write_text("changed")
    assert "/static/bundles/" not in scripts.page(PAGE)
    chunk.unlink()
    assert "/static/bundles/" not in scripts.page(PAGE)


def test_broken_or_out_of_scope_build_never_blocks_startup(tmp_path):
    from server.web_dashboard.solution_assets import mount_solution_assets
    _, _, folder, _, manifest = _built_page(tmp_path)
    for data in ("bad", "[]", "{}", json.dumps({**manifest, "sources": []}),
                 json.dumps({**manifest, "files": {**manifest["files"], "../unsafe.js": "a"}}),
                 json.dumps({**manifest, "entries": {"/static/app.js": "unpublished.js"}})):
        (folder / "manifest.json").write_text(data)
        scripts = mount_solution_assets(FastAPI(), tmp_path, 1 << 20)
        assert _map(scripts.page(PAGE))["/static/app.js"].startswith("/static/app.js?h=")


def test_the_page_names_every_script_by_its_content_and_both_its_addresses_lead_to_one(tmp_path):
    web = _folder(tmp_path)
    addresses = ScriptAddresses({"/static": web, "/platform/web": web, "/missing": tmp_path / "nowhere"})
    page = addresses.page(PAGE)
    entries = _map(page)
    assert entries["three"] == "https://cdn.test/three.js" and entries["/platform/web/"] == "/static/"
    app = entries["/static/app.js"]
    assert re.fullmatch(r"/static/app\.js\?h=[0-9a-f]{12}", app)
    # A second copy of a module would keep a state of its own.
    assert entries["/platform/web/app.js"] == app
    assert entries["/platform/web/shell/notice.js"] == entries["/static/shell/notice.js"] != app
    assert not any(address.endswith(".css") for address in entries)
    # The browser does not look a tag's own address up in the map.
    assert f'<link rel="modulepreload" href="{app}">' in page
    assert f'<script type="module" id="entry" src="{entries["/static/shell/notice.js"]}"></script>' in page
    assert re.search(r'<link rel="stylesheet" href="/static/app\.css\?h=[0-9a-f]{12}">', page)
    assert '<script src="/static/plain.js">' in page
    assert addresses.page("<p>no map</p>") == "<p>no map</p>"


def test_only_linked_local_styles_are_kept_and_edits_change_their_address(tmp_path):
    web = _folder(tmp_path)
    remote = '<link rel="stylesheet" href="https://test/app.css">'
    unknown = '<link rel="stylesheet" href="/static/app.css?theme=dark">'
    missing = '<link rel="stylesheet" href="/static/missing.css">'
    html = PAGE + remote + unknown + missing + '<link rel="stylesheet" href="/static/app.css" data-home-style>'
    addresses = ScriptAddresses({"/static": web})
    page = addresses.page(html)
    assert remote in page and unknown in page and missing in page
    links = re.findall(r'href="(/static/app\.css\?h=[0-9a-f]{12})"', page)
    assert len(links) == 2 and len(set(links)) == 1
    assert all('.css' not in key for key in _map(page))

    async def work(client):
        first = await client.get(links[0])
        assert first.text == 'a{}' and first.headers['cache-control'] == KEPT
        (web / 'app.css').write_text('a{color:red}')
        updated = addresses.page(html)
        assert links[0] not in updated
        assert (await client.get(links[0])).headers['cache-control'] == 'no-cache'
        new = re.search(r'href="(/static/app\.css\?h=[0-9a-f]{12})"', updated)[1]
        second = await client.get(new)
        assert second.text == 'a{color:red}' and second.headers['cache-control'] == KEPT
    _ask(RevalidatedStaticFiles(directory=web, cache_bytes=10_000), work)


def test_aliases_share_one_scan_and_one_file_check_per_page(tmp_path, monkeypatch):
    web = _folder(tmp_path)
    inspected, mark = [], ScriptAddresses._mark
    def track(path):
        inspected.append(path)
        return mark(path)
    monkeypatch.setattr(ScriptAddresses, '_mark', staticmethod(track))
    ScriptAddresses({'/static': web, '/platform/web': web}).page(PAGE)
    assert len(inspected) == len(set(inspected)) == 3


def test_only_a_changed_script_gets_another_address(tmp_path):
    web = _folder(tmp_path)
    addresses = ScriptAddresses({"/static": web})
    before = addresses.addresses()
    (web / "app.js").write_text("import './shell/notice.js'; // new")
    after = addresses.addresses()
    assert before["/static/app.js"] != after["/static/app.js"]
    assert before["/static/shell/notice.js"] == after["/static/shell/notice.js"]
    # Written again with the same content, as a checkout does: nothing to ask for.
    os.utime(web / "app.js", ns=(1, 1))
    assert addresses.addresses() == after


def test_the_page_opens_although_a_folder_goes_away_or_is_locked_while_it_is_looked_through(tmp_path, monkeypatch):
    web, look = _folder(tmp_path), os.scandir

    def scandir(folder):
        if str(folder).endswith("shell"):
            raise PermissionError(folder)
        return look(folder)
    monkeypatch.setattr(os, "scandir", scandir)
    page = ScriptAddresses({"/static": web}).page(PAGE)
    assert "?h=" in _map(page)["/static/app.js"] and "/static/shell/notice.js" not in _map(page)
    assert 'src="/static/shell/notice.js"' in page, "asked for by its plain address, as before"


def test_an_answer_is_kept_only_under_the_mark_of_what_it_holds(tmp_path):
    web = _folder(tmp_path)
    files = RevalidatedStaticFiles(directory=web, cache_bytes=1 << 20)
    addresses = ScriptAddresses({"/static": web})
    address = addresses.addresses()["/static/app.js"]

    async def work(client):
        kept = await client.get(address)
        assert kept.status_code == 200 and kept.headers["cache-control"] == KEPT
        again = await client.get(address, headers={"If-None-Match": kept.headers["etag"]})
        assert again.status_code == 304 and again.headers["cache-control"] == KEPT
        for other in ("/static/app.js", "/static/app.js?h=", "/static/app.js?h=000000000000", "/static/app.css?h=1",
                      address + "&x=1", "/static/shell/notice.js?" + address.partition("?")[2]):
            assert (await client.get(other)).headers["cache-control"] == "no-cache", other
        # A page opened before the change still gets a script, and does not keep it under the old mark.
        (web / "app.js").write_text("export const later = 2;")
        changed = await client.get(address)
        assert changed.text == "export const later = 2;" and changed.headers["cache-control"] == "no-cache"
        new = addresses.addresses()["/static/app.js"]
        assert new != address and (await client.get(new)).headers["cache-control"] == KEPT
        assert (await client.get(address)).headers["cache-control"] == "no-cache"
    _ask(files, work)


def test_the_pictures_of_the_entry_scenes_are_at_hand_on_the_next_page(tmp_path):
    """Before and after the sign-in alike: a change of page must not wait for the picture it already shows."""
    from server.simulation_host.access_forms import KEPT as BEFORE, asset_headers
    web = tmp_path / "web"
    (web / "shell/scenes").mkdir(parents=True)
    (web / "shell/scenes/seoul.webp").write_bytes(b"picture")
    (web / "shell/scenes/scene.js").write_text("export {};")
    (web / "shell/other.webp").write_bytes(b"picture")

    async def work(client):
        kept = {name: (await client.get(f"/static/{name}")).headers["cache-control"]
                for name in ("shell/scenes/seoul.webp", "shell/scenes/scene.js", "shell/other.webp")}
        assert kept == {"shell/scenes/seoul.webp": "private, max-age=3600", "shell/scenes/scene.js": "no-cache",
                        "shell/other.webp": "no-cache"}
        assert asset_headers("/static/shell/scenes/seoul.webp") == BEFORE
        assert BEFORE["Cache-Control"] == kept["shell/scenes/seoul.webp"]
        assert "no-store" in asset_headers("/static/shell/scenes/scene.js")["Cache-Control"]

    _ask(RevalidatedStaticFiles(directory=web, cache_bytes=1 << 20), work)


def test_a_script_changed_while_it_is_read_is_not_kept(tmp_path):
    web = _folder(tmp_path)
    address = ScriptAddresses({"/static": web}).addresses()["/static/app.js"]

    class Changing(RevalidatedStaticFiles):
        def _read_resource(self, path, original):
            (web / "app.js").write_bytes(b"other contents")
            return super()._read_resource(path, original)

    async def work(client):
        answer = await client.get(address)
        assert answer.content == b"other contents" and answer.headers["cache-control"] == "no-cache"
    _ask(Changing(directory=web), work)


def test_a_large_script_is_read_whole_and_sent_small(tmp_path):
    web = _folder(tmp_path)
    source = "export const row = 'kept for good';\n" * 12000
    (web / "app.js").write_text(source, newline="")
    address = ScriptAddresses({"/static": web}).addresses()["/static/app.js"]

    async def work(client):
        answer = await client.get(address)
        assert answer.text == source and answer.headers["cache-control"] == KEPT
        assert answer.headers["content-encoding"] == "gzip" and int(answer.headers["content-length"]) < len(source) / 10
    _ask(RevalidatedStaticFiles(directory=web, cache_bytes=1 << 20), work)


def test_every_script_of_the_program_answers_under_its_address():
    from server.web_dashboard.solution_assets import mount_solution_assets
    app = FastAPI()
    scripts = mount_solution_assets(app, ROOT, 32 << 20)
    for route, folder in (("/visualization", "visualization/web"), ("/communication", "communication/browser")):
        app.mount(route, RevalidatedStaticFiles(directory=ROOT / folder, cache_bytes=32 << 20))
    html = (ROOT / "platform/web/index.html").read_text(encoding="utf-8")
    entries = _map(scripts.page(html))
    marked = sorted({address for address in entries.values() if "?h=" in address})
    assert len(marked) > 600
    # Each file under one address only.
    assert len({address.partition("?")[0] for address in marked}) == len(marked)
    asked = [address for address in re.findall(r'<(?:script type="module"|link rel="modulepreload")[^>]*?(?:src|href)="([^"]+)"', html)]
    assert asked and all(address in entries for address in asked)
    # The two studios' own entries, started from the page by name.
    assert all(f"/solutions/aam/{name}/entry.js" in entries for name in ("aircraft_analysis/ui", "integrated_operations/ui/comm_studio"))

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for address in marked[::12]:
                answer = await client.get(address)
                assert answer.status_code == 200 and answer.headers["cache-control"] == KEPT, address
    asyncio.run(run())
