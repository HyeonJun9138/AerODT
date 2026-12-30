import asyncio
import gzip
import os

import httpx
from starlette.applications import Starlette
from starlette.routing import Mount

from communication.web.visual_static import BufferedModelFiles


def test_model_encodings_revalidation_head_and_changed_file(tmp_path):
    async def run():
        payload=b'glTF'+b'12345678'*10000
        file=tmp_path/'flight.glb'
        file.write_bytes(payload)
        files=BufferedModelFiles(directory=tmp_path)
        app=Starlette(routes=[Mount('/',app=files)])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test') as client:
            response=await client.get('/flight.glb',headers={'Accept-Encoding':'gzip'})
            assert response.content==payload
            assert response.headers['content-encoding']=='gzip'
            # Three's file loader counts decoded chunks. The wire length is shorter.
            assert int(response.headers['x-file-size'])==len(payload)
            assert int(response.headers['content-length'])==len(gzip.compress(payload,compresslevel=3,mtime=0))
            etag=response.headers['etag']
            assert (await client.get('/flight.glb',headers={'If-None-Match':etag})).status_code==304
            plain=await client.get('/flight.glb',headers={'Accept-Encoding':'gzip;q=0, identity'})
            assert plain.content==payload and 'content-encoding' not in plain.headers
            assert plain.headers['etag']!=etag
            head=await client.head('/flight.glb',headers={'Accept-Encoding':'gzip'})
            assert not head.content and head.headers['content-length']==response.headers['content-length']
            file.write_bytes(b'changed'+payload)
            changed=await client.get('/flight.glb',headers={'If-None-Match':etag})
            assert changed.status_code==200 and changed.content==b'changed'+payload
            assert len(files.cache)==1
            assert (await client.get('/%2e%2e/private.glb')).status_code in (404,405)
            assert (await client.post('/flight.glb')).status_code==405
    asyncio.run(run())


def test_model_read_coalesces_and_evicts_under_byte_budget(tmp_path):
    async def run():
        for i in range(3):
            (tmp_path/f'{i}.glb').write_bytes(os.urandom(2048))
        files=BufferedModelFiles(directory=tmp_path,cache_bytes=9000)
        count=0
        original=files.read_model
        def read(*args):
            nonlocal count
            count+=1
            return original(*args)
        files.read_model=read
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=files),base_url='http://test') as client:
            replies=await asyncio.gather(*(client.get('/0.glb') for _ in range(10)))
            assert all(r.status_code==200 for r in replies) and count==1
            for i in (1,2):
                await client.get(f'/{i}.glb')
            assert files.bytes<=9000 and len(files.cache)==2
    asyncio.run(run())


def test_model_range_and_oversized_files_keep_static_response(tmp_path):
    async def run():
        data=b'glTF0123456789'
        (tmp_path/'small.glb').write_bytes(data)
        files=BufferedModelFiles(directory=tmp_path,file_bytes=5)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=files),base_url='http://test') as client:
            response=await client.get('/small.glb',headers={'Accept-Encoding':'identity'})
            assert response.content==data and not files.cache
            files.file_bytes=100
            partial=await client.get('/small.glb',headers={'Range':'bytes=4-7','Accept-Encoding':'gzip'})
            assert partial.status_code==206 and partial.content==data[4:8]
            assert 'content-encoding' not in partial.headers and not files.cache
    asyncio.run(run())


def test_large_local_model_streams_unchanged_without_a_second_software_copy(tmp_path):
    async def run():
        payload = b'glTF' + b'abcdefgh'*140_000
        path = tmp_path/'cabin.glb'
        path.write_bytes(payload)
        files = BufferedModelFiles(directory=tmp_path)
        def unexpected(*args):
            raise AssertionError('compressing and buffering a local model')
        files.read_model = unexpected
        transport = httpx.ASGITransport(app=files,client=('127.0.0.1',5721))
        async with httpx.AsyncClient(transport=transport, base_url='http://127.0.0.1:8010') as client:
            first = await client.get('/cabin.glb')
            assert first.content == payload and 'content-encoding' not in first.headers
            assert first.headers['vary'] == 'Accept-Encoding'
            assert first.headers['cache-control'] == 'no-cache'
            tag = first.headers['etag']
            head = await client.head('/cabin.glb')
            assert head.headers['etag'] == tag and int(head.headers['content-length']) == len(payload)
            again = await client.get('/cabin.glb', headers={'If-None-Match':tag})
            assert again.status_code == 304 and not again.content and again.headers['vary'] == 'Accept-Encoding'
            partial = await client.get('/cabin.glb', headers={'range':'bytes=4-7'})
            assert partial.status_code == 206 and partial.content == payload[4:8]
            path.write_bytes(b'changed'+payload)
            changed = await client.get('/cabin.glb', headers={'If-None-Match':tag})
            assert changed.content == b'changed'+payload and changed.headers['etag'] != tag
            assert not files.preparing and not files.cache and not files.bytes
    asyncio.run(run())


def test_only_the_remote_gzip_representation_is_retained_and_validated(tmp_path):
    async def run():
        payload = b'glTF' + b'abcdefgh'*140_000
        path = tmp_path/'cabin.glb'
        path.write_bytes(payload)
        files = BufferedModelFiles(directory=tmp_path)
        remote = httpx.ASGITransport(app=files, client=('192.0.2.7',5721))
        local = httpx.ASGITransport(app=files, client=('::1',5721))
        async with httpx.AsyncClient(transport=remote, base_url='http://test') as net, \
                   httpx.AsyncClient(transport=local, base_url='http://localhost:8010') as here:
            plain = await here.get('/cabin.glb', headers={'Accept-Encoding':'gzip, deflate'})
            assert 'content-encoding' not in plain.headers
            req = {'Accept-Encoding':'gzip', 'If-None-Match':plain.headers['etag']}
            g = await net.get('/cabin.glb', headers=req)
            assert g.status_code == 200 and g.content == payload
            assert g.headers['content-encoding'] == 'gzip' and g.headers['etag'] != plain.headers['etag']
            assert files.bytes == int(g.headers['content-length'])
            same = await net.get('/cabin.glb', headers={'Accept-Encoding':'gzip','If-None-Match':g.headers['etag']})
            assert same.status_code == 304 and same.headers['vary'] == 'Accept-Encoding'
            for enc in ('gzip, identity;q=0', 'gzip, *;q=0'):
                forced = await here.get('/cabin.glb', headers={'Accept-Encoding':enc})
                assert forced.content == payload and forced.headers['etag'] == g.headers['etag']
            identity = await net.get('/cabin.glb', headers={'Accept-Encoding':'identity','If-None-Match':g.headers['etag']})
            assert identity.content == payload and 'content-encoding' not in identity.headers
            assert len(files.cache)==1 and files.bytes == int(g.headers['content-length'])
    asyncio.run(run())


def test_many_small_modules_use_at_most_two_worker_dispatches_each(tmp_path, monkeypatch):
    """Avoid queuing an open, read and close separately behind each simulation tick."""
    import anyio.to_thread
    from communication.web.visual_static import RevalidatedStaticFiles

    async def run():
        files = RevalidatedStaticFiles(directory=tmp_path)
        app = Starlette(routes=[Mount('/', app=files)])
        dispatches = []
        dispatch = anyio.to_thread.run_sync

        async def counted(fn, *args, **kwargs):
            dispatches.append(fn)
            return await dispatch(fn, *args, **kwargs)

        monkeypatch.setattr(anyio.to_thread, 'run_sync', counted)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            await client.head('/check')
            for name in ('module.js', 'console.css', 'translation.json', 'plane.svg'):
                file = tmp_path / name
                source = ('테스트' * 10_000).encode()
                file.write_bytes(source)
                dispatches.clear()
                response = await client.get('/' + name)
                assert response.content == source
                assert 0 < len(dispatches) <= 2, (name, dispatches)
                assert response.headers['cache-control'] == 'no-cache'
                assert int(response.headers['content-length']) == len(source)
                etag = response.headers['etag']
                check = await client.get('/' + name, headers={'If-None-Match': etag})
                assert check.status_code == 304 and not check.content
                assert check.headers['cache-control'] == 'no-cache'
                assert check.headers['etag'] == etag
                file.write_bytes(b'revised')
                changed = await client.get('/' + name, headers={'If-None-Match': etag})
                assert changed.content == b'revised' and changed.headers['etag'] != etag
    asyncio.run(run())


def test_module_method_range_head_and_large_reads_keep_static_semantics(tmp_path):
    from communication.web.visual_static import RevalidatedStaticFiles

    async def run():
        root = tmp_path / 'web'
        root.mkdir()
        (root / 'entry.js').write_bytes(b'export const n=1;')
        (root / 'icons.svg').write_bytes(b'x' * 524288)
        files = RevalidatedStaticFiles(directory=root)
        app = Starlette(routes=[Mount('/', app=files)])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            head = await client.head('/entry.js')
            assert head.status_code == 200 and not head.content
            assert int(head.headers['content-length']) == 17
            part = await client.get('/entry.js', headers={'Range': 'bytes=7-11'})
            assert part.status_code == 206 and part.content == b'const'
            assert part.headers['cache-control'] == 'no-cache'
            assert (await client.get('/icons.svg')).content == b'x' * 524288
            assert (await client.get('/missing.js')).status_code == 404
            assert (await client.post('/entry.js')).status_code == 405
    asyncio.run(run())


def test_resource_changed_after_validation_is_not_served_with_old_headers(tmp_path):
    from communication.web.visual_static import RevalidatedStaticFiles

    async def run():
        source = tmp_path / 'ui.js'
        source.write_bytes(b'before')

        class ChangingFiles(RevalidatedStaticFiles):
            def _read_resource(self, path, original):
                source.write_bytes(b'new contents')
                return super()._read_resource(path, original)

        files = ChangingFiles(directory=tmp_path)
        app = Starlette(routes=[Mount('/', app=files)])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            previous = await client.head('/ui.js')
            response = await client.get('/ui.js')
            assert response.content == b'new contents'
            assert int(response.headers['content-length']) == len(response.content)
            assert response.headers['etag'] != previous.headers['etag']
            assert (await client.head('/ui.js')).headers['etag'] == response.headers['etag']
    asyncio.run(run())


def test_remapped_static_paths_share_revalidation_and_cache_budget(tmp_path):
    from communication.web.visual_static import RevalidatedStaticFiles

    async def run():
        public = tmp_path / "web"
        feature = tmp_path / "feature" / "ui"
        export = tmp_path / "cinema" / "export"
        public.mkdir()
        feature.mkdir(parents=True)
        export.mkdir(parents=True)
        (feature.parent / "analysis.py").write_bytes(b"private source")
        entry = ("export const name = 'orbit';\n" * 80).encode()
        (feature / "entry.js").write_bytes(entry)
        (public / "shell.js").write_bytes(entry)
        cinema_entry = b"export const capture = true;\n" * 80
        (export / "cinema_export.js").write_bytes(cinema_entry)
        (export / "draft.json").write_text("{}")
        gallery = public / "library" / "gallery"
        gallery.mkdir(parents=True)
        (gallery / "cinema_export.js").write_bytes(b"local re-export")
        (gallery / "studio.js").write_bytes(entry)
        files = RevalidatedStaticFiles(
            directory=public, cache_bytes=4096,
            mounted_directories={"domains/satellite/design": feature},
            mounted_files={"library/gallery/cinema_export.js": export / "cinema_export.js"},
        )
        app = Starlette(routes=[Mount("/static", app=files)])
        old_url = "/static/domains/satellite/design/entry.js"
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for url, expected in (("/static/shell.js", entry), (old_url, entry),
                                  ("/static/library/gallery/cinema_export.js", cinema_entry),
                                  ("/static/library/gallery/studio.js", entry)):
                first = await client.get(url)
                assert first.content == expected
                assert first.headers["cache-control"] == "no-cache"
                assert first.headers["content-encoding"] == "gzip"
                second = await client.get(url, headers={"If-None-Match": first.headers["etag"]})
                assert second.status_code == 304 and not second.content
            assert len(files.cache) == 4 and files.bytes <= files.cache_bytes
            assert (await client.get("/static/library/gallery/draft.json")).status_code == 404
            assert (await client.get("/static/cinema/export/cinema_export.js")).status_code == 404
            assert (await client.get("/static/domains/satellite/design/%2e%2e/analysis.py")).status_code == 404
            assert (await client.get("/static/domains/satellite/design-not/entry.js")).status_code == 404

    asyncio.run(run())


def test_solution_web_routes_preserve_the_cache_and_legacy_asset_links(tmp_path):
    from fastapi import FastAPI
    from server.web_dashboard.solution_assets import mount_solution_assets

    async def run():
        import json

        web = tmp_path / "platform/web"
        feature = tmp_path / "solutions/satellite/orbit_design/ui"
        web.mkdir(parents=True)
        feature.mkdir(parents=True)
        (feature.parent / "analysis.py").write_bytes(b"private source")
        script = b"export const orbit = true;\n" * 80
        (feature / "entry.js").write_bytes(script)
        (web / "app.js").write_bytes(script)
        legacy = "/static/domains/satellite/sdc/orbit_design"
        current = "/solutions/satellite/orbit_design/ui"
        (web / "solution_asset_paths.json").write_text(json.dumps([
            {"previous": legacy, "current": current, "file": False},
        ]), encoding="utf-8")
        app = FastAPI()
        mount_solution_assets(app, tmp_path, 4096)
        files = next(route.app.files for route in app.routes if route.name == "solution_resources")
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            first = await client.get(current + "/entry.js")
            assert first.status_code == 200 and first.content == script
            assert first.headers["content-encoding"] == "gzip"
            assert first.headers["cache-control"] == "no-cache"
            previous = await client.get(legacy + "/entry.js?v=1")
            assert previous.status_code == 307
            assert previous.headers["location"] == current + "/entry.js?v=1"
            revalidated = await client.get(previous.headers["location"], headers={"If-None-Match": first.headers["etag"]})
            assert revalidated.status_code == 304 and not revalidated.content

            shell = await client.get("/static/app.js")
            alias = await client.get("/platform/web/app.js")
            assert shell.content == alias.content == script
            assert shell.headers["etag"] == alias.headers["etag"]
            assert len(files.cache) == 2 and files.bytes <= files.cache_bytes
            assert (await client.get("/solutions/satellite/orbit_design/analysis.py")).status_code == 404
            assert (await client.get(current + "/%2e%2e/analysis.py")).status_code == 404

    asyncio.run(run())


def test_simultaneous_dashboard_clients_share_compressed_resources_but_revalidate(tmp_path):
    from communication.web.visual_static import RevalidatedStaticFiles

    class RecordingFiles(RevalidatedStaticFiles):
        reads = 0

        def _read_resource(self, path, stat):
            self.reads += 1
            return super()._read_resource(path, stat)

    async def run():
        f = tmp_path / 'entry.js'
        data = b'export const entry=1;\n' * 1000
        f.write_bytes(data)
        files = RecordingFiles(directory=tmp_path, cache_bytes=4096)
        app = Starlette(routes=[Mount('/', app=files)])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            answers = await asyncio.gather(*(client.get('/entry.js') for _ in range(16)))
            assert files.reads == 1
            assert all(r.content == data and r.headers['Content-Encoding'] == 'gzip' for r in answers)
            etag = answers[0].headers['etag']
            assert (await client.get('/entry.js', headers={'If-None-Match':etag})).status_code == 304
            assert (await client.get('/entry.js', headers={'range':'bytes=1-4'})).content == data[1:5]
            plain = await client.get('/entry.js', headers={'Accept-Encoding':'identity'})
            assert plain.content == data and 'content-encoding' not in plain.headers
            f.write_bytes(data + b'// edit')
            newer = await client.get('/entry.js', headers={'If-None-Match':etag})
            assert newer.content == data + b'// edit' and newer.headers['etag'] != etag
            assert files.bytes <= 4096 and not files.preparing
    asyncio.run(run())


def test_retired_web_entries_resolve_to_one_cacheable_solution_file():
    import json
    from pathlib import Path

    from fastapi import FastAPI
    from server.web_dashboard.solution_assets import mount_solution_assets

    root = Path(__file__).resolve().parents[2]
    web = root / "platform/web"
    routes = json.loads((web / "solution_asset_paths.json").read_text(encoding="utf-8"))
    entries = [(Path(name).name, route["current"] + "/" + name)
               for route in routes for name in route.get("previous_entries", [])]
    assert entries and len(dict(entries)) == len(entries)

    async def run():
        app = FastAPI()
        mount_solution_assets(app, root, 8 * 1024 * 1024)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for name, target in entries:
                assert not (web / name).exists()
                expected = (root / target.lstrip("/")).read_bytes()
                for prefix in ("/static/", "/platform/web/"):
                    response = await client.get(prefix + name + "?v=42", follow_redirects=True)
                    assert [r.status_code for r in response.history] == [307]
                    assert response.url.path == target and response.url.query == b"v=42"
                    assert response.status_code == 200 and response.content == expected
                    cached = await client.get(response.url, headers={"If-None-Match": response.headers["etag"]})
                    assert cached.status_code == 304 and not cached.content

    asyncio.run(run())
