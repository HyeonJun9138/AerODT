"""Revalidated dashboard resources and bounded GLB delivery."""
import asyncio
import gzip
import os
from collections import OrderedDict
from pathlib import Path

from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers
from starlette.responses import FileResponse, Response
from starlette.staticfiles import StaticFiles, NotModifiedResponse

from communication.web.script_addresses import KEPT, SCENES, SCENES_KEPT, names_its_content
from communication.web.vworld_routes import accepts_gzip


# The map and the operator usually run on the same machine. Large GLBs
# already live in the OS file cache. The first frame need not wait for gzip.
_STREAM_SIZE = 256*1024
_LOCAL = ('127.0.0.1', '::1', 'localhost', '::ffff:127.0.0.1')


def _local_identity(scope, headers):
    client = scope.get('client')
    if not client or client[0] not in _LOCAL:
        return False
    host = headers.get('host', '').lower()
    host = host.split(']')[0][1:] if host.startswith('[') else host.split(':')[0]
    if host not in _LOCAL:
        return False
    # A local caller can still require a coded representation.
    for item in headers.get('accept-encoding', '').lower().split(','):
        name, *options = item.split(';')
        if name.strip() not in ('identity', '*'):
            continue
        for option in options:
            key, _, value = option.partition('=')
            if key.strip() == 'q' and value.strip() not in ('1','1.0','1.00','1.000'):
                return False
    return True


class RevalidatedStaticFiles(StaticFiles):
    """Browser modules import each other by bare path, so every file must be
    revalidated on load: a heuristically cached importer next to a freshly edited
    dependency fails the whole boot. The ETag keeps a revalidation a 304. Only an
    address that names the content (script_addresses.py) needs no second question."""

    def __init__(self, *args, cache_bytes=0, mounted_directories=None, mounted_files=None, bundle=None,
                 pinned_versions=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.bundle = bundle
        self.pinned_versions = pinned_versions or {}
        self.mounted_directories = tuple(
            (os.path.join(os.path.normpath(prefix), ""), StaticFiles(directory=directory, check_dir=False))
            for prefix, directory in (mounted_directories or {}).items()
        )
        self.mounted_files = {}
        for public_path, source in {**(mounted_files or {}), **(bundle.files if bundle else {})}.items():
            source = Path(source)
            self.mounted_files[os.path.normpath(public_path)] = (
                StaticFiles(directory=source.parent, check_dir=False), source.name,
            )
        self.cache_bytes = cache_bytes
        self.cache = OrderedDict()
        self.preparing = {}
        self.bytes = 0

    def lookup_path(self, path):
        # Keep one cache budget and let StaticFiles enforce containment in each root.
        if path in self.mounted_files:
            files, filename = self.mounted_files[path]
            location, stat = files.lookup_path(filename)
            if path in self.pinned_versions:
                if not stat or self.pinned_versions[path] != (location, stat.st_mtime_ns, stat.st_size):
                    return "", None
            return location, stat
        for prefix, files in self.mounted_directories:
            if path.startswith(prefix):
                return files.lookup_path(path[len(prefix):])
        return super().lookup_path(path)

    @staticmethod
    def _read_resource(path, original):
        # Open, read and close in the same worker. Check the opened file is
        # still the one validated by StaticFiles for this request.
        try:
            with open(path, 'rb') as source:
                data = source.read(original.st_size + 1)
                actual = os.fstat(source.fileno())
        except OSError:
            return None
        if (len(data) != original.st_size or actual.st_mtime_ns != original.st_mtime_ns
                or not os.path.samestat(actual, original)):
            return None
        return data

    def _compress(self, path, stat):
        data = self._read_resource(path, stat)
        return None if data is None else gzip.compress(data, compresslevel=3, mtime=0)

    async def _prepare(self, key, stat):
        try:
            data = await run_in_threadpool(self._compress, key[0], stat)
            if data is not None and len(data) <= self.cache_bytes:
                while self.cache and self.bytes + len(data) > self.cache_bytes:
                    self.bytes -= len(self.cache.popitem(last=False)[1])
                self.cache[key] = data
                self.bytes += len(data)
            return data
        finally:
            self.preparing.pop(key, None)

    async def _gzip_resource(self, path, stat):
        # Cache a single compressed representation per file version. A
        # cancelled page must not cancel the read shared with other browsers.
        key = (path, stat.st_dev, stat.st_ino, stat.st_mtime_ns, stat.st_size)
        if key in self.cache:
            self.cache.move_to_end(key)
            return self.cache[key]
        task = self.preparing.get(key)
        if task is None:
            task = self.preparing[key] = asyncio.create_task(self._prepare(key, stat))
        return await asyncio.shield(task)

    async def get_response(self, path, scope):
        # Leave path checks, conditional requests and ranges to StaticFiles.
        response = await super().get_response(path, scope)
        if (scope['method'] != 'GET' or not isinstance(response, FileResponse)
                or not path.lower().endswith(('.js', '.mjs', '.css', '.json', '.svg'))
                or (response.stat_result.st_size > _STREAM_SIZE and response.headers['cache-control'] != KEPT)
                or 'range' in Headers(scope=scope)):
            return response
        if (self.cache_bytes and response.stat_result.st_size >= 1000
                and accepts_gzip(Headers(scope=scope).get('accept-encoding', ''))):
            data = await self._gzip_resource(response.path, response.stat_result)
            if data is not None:
                response.headers['content-encoding'] = 'gzip'
                response.headers['content-length'] = str(len(data))
                response.headers.add_vary_header('Accept-Encoding')
        else:
            data = await run_in_threadpool(self._read_resource, response.path, response.stat_result)
        if data is None:  # Changed while opening. Resolve fresh headers as well.
            return await super().get_response(path, scope)
        return Response(data, status_code=response.status_code, headers=response.headers)

    def _scene_picture(self, scope):
        path = Path(self.get_path(scope)).as_posix()
        return path.startswith(SCENES) and path.endswith(".webp")

    def file_response(self, full_path, stat_result, scope, *args, **kwargs):
        response = super().file_response(full_path, stat_result, scope, *args, **kwargs)
        # An unregistered .mjs extension on Windows otherwise becomes text/plain.
        # Module scripts require a JavaScript MIME type even for same-origin imports.
        if isinstance(response, FileResponse) and str(full_path).lower().endswith(".mjs"):
            response.headers["Content-Type"] = "text/javascript; charset=utf-8"
        pinned = self.bundle and self.bundle.keeps(full_path, stat_result)
        if self.pinned_versions and not pinned:
            pinned = self.pinned_versions.get(self.get_path(scope)) == (
                full_path, stat_result.st_mtime_ns, stat_result.st_size)
        again = SCENES_KEPT if self._scene_picture(scope) else "no-cache"
        response.headers["Cache-Control"] = KEPT if pinned or names_its_content(scope, full_path, stat_result) else again
        return response


class BufferedModelFiles(StaticFiles):
    def __init__(self, *args, cache_bytes=32*1024*1024, file_bytes=20*1024*1024, **kwargs):
        super().__init__(*args, **kwargs)
        self.cache_bytes, self.file_bytes = cache_bytes, file_bytes
        self.cache = OrderedDict()
        self.preparing = {}
        self.bytes = 0
        self.slots = asyncio.Semaphore(2)

    @staticmethod
    def read_model(path, signature, limit):
        with open(path, 'rb') as file:
            data = file.read(min(limit, signature[1])+1)
        stat = Path(path).stat()
        if len(data)!=signature[1] or len(data)>limit or (stat.st_mtime_ns, stat.st_size)!=signature:
            return None
        # Identity for large models always streams from FileResponse.
        return (b'' if len(data) >= _STREAM_SIZE else data), gzip.compress(data, compresslevel=3, mtime=0)

    async def prepare(self, key, signature):
        async with self.slots:
            value = await asyncio.to_thread(self.read_model, key[0], signature, self.file_bytes)
        if value is not None:
            size = sum(map(len, value))
            if size<=self.cache_bytes:
                # Remove earlier versions of this file as well as oldest entries.
                for old in list(self.cache):
                    if old[0]==key[0]:
                        self.bytes-=sum(map(len, self.cache.pop(old)))
                while self.cache and self.bytes+size>self.cache_bytes:
                    _, evicted = self.cache.popitem(last=False)
                    self.bytes-=sum(map(len, evicted))
                self.cache[key]=value
                self.bytes+=size
        return value

    async def get_response(self, path, scope):
        # StaticFiles continues to check methods, path, symlinks and ranges.
        # For full models, compare the ETag after selecting the encoding.
        headers = Headers(scope=scope)
        full = path.lower().endswith('.glb') and 'range' not in headers
        check = scope
        if full and ('if-none-match' in headers or 'if-modified-since' in headers):
            check = dict(scope, headers=[(k,v) for k,v in headers.raw
                                        if k not in (b'if-none-match', b'if-modified-since')])
        response = await super().get_response(path, check)
        response.headers['Cache-Control'] = 'no-cache'
        if not full or not isinstance(response, FileResponse):
            return response
        stat = response.stat_result
        stream = stat.st_size >= _STREAM_SIZE
        encoded = (stat.st_size <= self.file_bytes
                   and accepts_gzip(headers.get('accept-encoding', ''))
                   and not (stream and _local_identity(scope, headers)))
        response.headers['Vary'] = 'Accept-Encoding'
        result_headers = dict(response.headers)
        if encoded:
            result_headers['content-encoding'] = 'gzip'
            result_headers['etag'] = response.headers['etag'].rstrip('"')+'-gzip"'
        if self.is_not_modified(Headers(result_headers), headers):
            return NotModifiedResponse(result_headers)
        if stream and not encoded:
            # Keep ASGI backpressure. In a 36 MB cockpit model this avoids
            # over 500 thread-pool handoffs and two Python heap copies.
            response.chunk_size = min(4*1024*1024, stat.st_size+1)
            return response
        if stat.st_size > self.file_bytes:
            return response
        signature = (stat.st_mtime_ns, stat.st_size)
        key = (response.path, *signature)
        value = self.cache.get(key)
        if value is not None:
            self.cache.move_to_end(key)
        else:
            task = self.preparing.get(key)
            if task is None:
                if len(self.preparing)>=8:
                    return response
                task = asyncio.create_task(self.prepare(key, signature))
                self.preparing[key]=task
                def finished(done):
                    self.preparing.pop(key, None)
                    if not done.cancelled():
                        done.exception()
                task.add_done_callback(finished)
            # Disconnecting one client must not cancel another client's shared read.
            value = await asyncio.shield(task)
        if value is None:
            return response
        body = value[1 if encoded else 0]
        if encoded:
            # Three.js measures the decompressed stream against X-File-Size.
            # Content-Length remains the encoded length used by HTTP.
            result_headers['x-file-size'] = str(stat.st_size)
        result_headers['content-length']=str(len(body))
        return Response(content=b'' if scope['method']=='HEAD' else body,
                        headers=result_headers, media_type='model/gltf-binary')
