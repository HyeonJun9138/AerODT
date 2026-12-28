"""V-World tile texture conversion in child processes.

texture2ddecoder and Pillow's BC/WebP encoders keep the GIL for their whole
call (measured: four threads ran 0.94x as fast as one). Converting in the
server's own threads therefore stalls the event loop and the simulation tick
for every tile, and however many slots are open the conversions run one at a
time. Each worker here is a plain ``python -m`` child of the same interpreter
(it imports only the texture module, never the dashboard application) that
converts one tile at a time over its stdin/stdout. The server thread waiting
on the pipe holds no GIL.

A worker that dies is discarded and replaced on the next request; the caller
falls back to converting in-process if workers cannot be started at all, so
the map never depends on this pool.
"""
import os
import pickle
import queue
import struct
import subprocess
import sys
import threading

from communication.external.vworld_texture import CODECS

REQUEST = struct.Struct("<4sBBI")   # magic, codec index, detail (0 full, 1 overview, 2 far), byte length
FAR = 2
RESPONSE = struct.Struct("<4sBI")   # magic, ok flag, byte length
MAGIC = b"VWT1"
# A relayed tileset document job (vworld.relay_documents): the body is the
# upstream path, a newline and the upstream bytes; the answer is the pickled
# {path: gzip bytes} of the document and its parts. Parsing, splitting and
# rewriting a district document is CPU-bound Python that would otherwise hold
# the server's GIL.
DOCUMENT_MAGIC = b"VWD1"
MAX_MESSAGE_BYTES = 256 * 1024 * 1024
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def _read_exact(stream, size):
    chunks, remaining = [], size
    while remaining:
        chunk = stream.read(remaining)
        if not chunk:
            return None
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def serve(stdin, stdout):
    """Worker loop: one request, one response, until the parent closes stdin."""
    from communication.external.vworld_texture import modernize_b3dm
    import texture2ddecoder  # noqa: F401  (loaded before the first tile arrives)
    from PIL import Image  # noqa: F401
    from communication.external import vworld_join  # noqa: F401  (numpy takes 0.12 s to load)
    while True:
        head = _read_exact(stdin, REQUEST.size)
        if head is None:
            return
        magic, codec, overview, length = REQUEST.unpack(head)
        if magic not in (MAGIC, DOCUMENT_MAGIC) or codec >= len(CODECS) or length > MAX_MESSAGE_BYTES:
            return
        content = _read_exact(stdin, length)
        if content is None:
            return
        try:
            if magic == DOCUMENT_MAGIC:
                from communication.external.vworld import relay_documents
                upstream, _, body = content.partition(b"\n")
                documents = relay_documents(body, upstream.decode("utf-8"), CODECS[codec])
                result, ok = pickle.dumps(documents, protocol=pickle.HIGHEST_PROTOCOL), 1
            elif overview == FAR:
                from communication.external.vworld_far import far_b3dm
                result, ok = far_b3dm(content), 1
            else:
                result, ok = modernize_b3dm(content, overview=bool(overview), codec=CODECS[codec]), 1
        except Exception as error:  # reported to the caller, never fatal here
            result, ok = f"{type(error).__name__}: {error}"[:500].encode(), 0
        stdout.write(RESPONSE.pack(MAGIC, ok, len(result)))
        stdout.write(result)
        stdout.flush()


class TextureConversionError(RuntimeError):
    """The worker answered, but the tile could not be converted."""


class _Worker:
    def __init__(self):
        # Below normal: conversion is background work and must not take CPU
        # from the browser rendering on the same machine or the simulation.
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0)
        self.process = subprocess.Popen(
            [sys.executable, "-m", "communication.external.vworld_texture_worker"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            cwd=ROOT, creationflags=flags)

    def convert(self, content, overview, codec):
        return self._call(MAGIC, CODECS.index(codec), 1 if overview else 0, content)

    def far(self, content):
        return self._call(MAGIC, 0, FAR, content)

    def relay_documents(self, content, upstream, codec):
        body = upstream.encode("utf-8") + b"\n" + content
        return pickle.loads(self._call(DOCUMENT_MAGIC, CODECS.index(codec), 0, body))

    def _call(self, magic, codec, flag, content):
        self.process.stdin.write(REQUEST.pack(magic, codec, flag, len(content)))
        self.process.stdin.write(content)
        self.process.stdin.flush()
        head = _read_exact(self.process.stdout, RESPONSE.size)
        if head is None:
            raise EOFError("texture worker exited")
        magic, ok, length = RESPONSE.unpack(head)
        if magic != MAGIC or length > MAX_MESSAGE_BYTES:
            raise EOFError("texture worker protocol error")
        body = _read_exact(self.process.stdout, length)
        if body is None:
            raise EOFError("texture worker exited")
        if not ok:
            raise TextureConversionError(body.decode("utf-8", "replace"))
        return body

    def close(self):
        try:
            self.process.stdin.close()
        except OSError:
            pass
        try:
            self.process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.process.kill()


class TextureWorkerPool:
    """Blocking, thread-safe pool of conversion workers; call it from a
    worker thread (asyncio.to_thread). Workers start on first demand."""

    def __init__(self, workers=None):
        self.size = max(1, int(workers or min(6, max(1, (os.cpu_count() or 2) // 4))))
        self._idle = queue.SimpleQueue()
        self._lock = threading.Condition()
        self._created = 0
        self._closed = False
        self.failures = 0

    def _take(self):
        with self._lock:
            while True:
                if self._closed:
                    raise RuntimeError("texture worker pool closed")
                try:
                    return self._idle.get_nowait()
                except queue.Empty:
                    if self._created < self.size:
                        self._created += 1
                        break
                self._lock.wait(timeout=0.5)
        try:
            worker = _Worker()
        except BaseException:
            with self._lock:
                self._created -= 1
                self._lock.notify()
            raise
        with self._lock:
            if not self._closed:
                return worker
            self._created -= 1
        worker.close()
        raise RuntimeError("texture worker pool closed")

    def warm(self, most=None):
        """Start every worker now (or as many as make `most`), so the first tiles
        of a view do not each wait for an interpreter to start."""
        started = 0
        while True:
            with self._lock:
                if self._closed or self._created >= (most or self.size):
                    break
                self._created += 1
            try:
                worker = _Worker()
            except Exception:
                with self._lock:
                    self._created -= 1
                    self._lock.notify()
                break
            started += 1
            # The first request may use this worker while the next starts.
            self._release(worker)
        return started

    def _release(self, worker):
        # Test-and-enqueue atomically with close. Even a rejected tile must
        # not leave its child on a queue that will never be drained again.
        with self._lock:
            if not self._closed:
                self._idle.put(worker)
                self._lock.notify()
                return
            self._created -= 1
        worker.close()

    def convert(self, content, *, overview=False, codec="webp"):
        return self._run(lambda worker: worker.convert(content, overview, codec))

    def far(self, content):
        """vworld_far.far_b3dm in a worker: the far stand-in of one mesh tile."""
        return self._run(lambda worker: worker.far(content))

    def relay_documents(self, content, upstream, codec="webp"):
        """vworld.relay_documents in a worker: {path: gzip bytes}."""
        return self._run(lambda worker: worker.relay_documents(content, upstream, codec))

    def _run(self, job):
        worker = self._take()
        try:
            result = job(worker)
        except TextureConversionError:
            self._release(worker)
            raise
        except BaseException:
            # A broken pipe or a dead child: never reuse it.
            with self._lock:
                self._created -= 1
                self.failures += 1
                self._lock.notify()
            worker.close()
            raise
        self._release(worker)
        return result

    def retire_idle(self, keep=0):
        """Release idle processes beyond `keep`. Return True if none are in use or starting."""
        retired = []
        with self._lock:
            while self._idle.qsize() > keep:
                retired.append(self._idle.get_nowait())
            self._created -= len(retired)
            self._lock.notify_all()
        for worker in retired:
            worker.close()
        with self._lock:
            idle = self._idle.qsize()
            return self._created == idle and idle <= keep

    def close(self):
        with self._lock:
            self._closed = True
            self._lock.notify_all()
        self.retire_idle()


if __name__ == "__main__":
    serve(sys.stdin.buffer, sys.stdout.buffer)
