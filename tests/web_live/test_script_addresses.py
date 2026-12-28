"""Scripts under addresses that name their content: kept for good, and never an old one."""
import asyncio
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
    assert '<link rel="stylesheet" href="/static/app.css?v=1">' in page and '<script src="/static/plain.js">' in page
    assert addresses.page("<p>no map</p>") == "<p>no map</p>"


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
