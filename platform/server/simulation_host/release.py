"""Desktop web releases and read-only, same-origin shutdown notifications."""
import asyncio
from contextlib import closing
from datetime import datetime, timedelta, timezone
import hashlib
import json
import math
import os
import signal
import sqlite3
import time

import uvicorn
from starlette.websockets import WebSocketDisconnect


# The product's one version (2026-12-17, the user: "전체적으로 한곳에서 받아서 바꿔지게"): every page shows
# f"{BASE}.{patch}" from the server (shell/server_notice.js fills each [data-server-version]: the home screen's foot,
# the sign-in, account and monitor pages), and CMakeLists.txt reads BASE from this line. Raise it here only.
BASE = "0.8"

# The notes file is append-only across minor versions. Start numbering each series at
# its first published note, independent of whether this machine ran older releases.
_SERIES_START = {"0.8": "93ae3df6d78085a19ec6c143225a84a9a0fc85841f306ea00f0acaadd2c5cb09"}
COUNTDOWN = 10
CHANNEL = "/ws/server-notice"


# Only these public labels and the reviewed bilingual notes may leave the server.
# Paths, private development logs and identifiers are never release notes.
NOTES = "configs/simulation_host/updates.json"
AREAS = {
    "models": ("기체와 시뮬레이션 모델", "Aircraft and simulation models"),
    "scene": ("지도와 3D 화면", "Maps and 3D scenes"),
    "drone": ("조종 연습", "Pilot Training"),
    "uam": ("AAM 운항", "AAM operations"),
    "ui": ("화면과 조작", "Interface and controls"),
    "engine": ("시뮬레이션 엔진", "Simulation engine"),
    "settings": ("운용 설정", "Simulation settings"),
    "host": ("플랫폼", "Platform"),
}


def _area(name):
    for prefix, key in (("models/visual_assets/", "scene"),
                        ("models/", "models"), ("visualization/", "scene"),
                        ("solutions/aam/flight_simulation/ui/", "drone"), ("solutions/aam/flight_simulation/mission/", "drone"),
                        ("solutions/aam/integrated_operations/ui/", "uam"), ("solutions/aam/integrated_operations/mission/", "uam"),
                        ("platform/web/", "ui"), ("configs/", "settings"),
                        ("engine/", "engine"), ("digital_twin/", "engine"), ("foundation/", "engine")):
        if name.startswith(prefix):
            return key
    return "host"


def _build(root):
    """Fingerprint shipped inputs including models and settings, never the running workspace."""
    groups = {}
    manifest = b"[]"
    folders = ("foundation", "engine", "solutions", "models", "intelligence", "visualization",
               "communication", "platform", "configs", "user_application", "digital_twin", "ai_pnp",
               "data/python", "data/settings", "data/simulation", "data/include", "data/src",
               "data/ingestion", "data/imagery", "data/reports")

    def add(path, name):
        nonlocal manifest
        with open(path, "rb") as source:
            if name == NOTES:
                manifest = source.read()
                content = hashlib.sha256(manifest)
            else:
                content = hashlib.sha256()
                while chunk := source.read(128 * 1024):
                    content.update(chunk)
        digest = groups.setdefault(_area(name), hashlib.sha256())
        digest.update(name.encode() + b"\x00" + content.digest())

    def scan(folder, relative):
        # Use directory entries directly. On Windows this avoids a separate
        # filesystem query per tile just to check for links.
        with os.scandir(folder) as entries:
            children = sorted(entries, key=lambda item: item.name)
        for item in children:
            name = item.name
            if name.startswith((".", "mumt", "__pycache__")) or item.is_symlink():
                continue
            key = f"{relative}/{name}"
            if item.is_dir():
                if name not in {"node_modules", "vendor", "third_party", "build", "logs", "sessions",
                                "credentials", "secrets", "tests"}:
                    scan(item.path, key)
            elif item.is_file() and name != "AGENTS.md" and not name.lower().endswith(
                    (".pyc", ".pyo", ".log", ".tmp", ".bak", ".sqlite3", ".db", ".pem", ".key", ".pfx", ".pdb")):
                add(item.path, key)

    for name in ("CMakeLists.txt", "data/CMakeLists.txt"):
        if (root / name).is_file():
            add(root / name, name)
    for folder in folders:
        if (root / folder).is_dir():
            scan(root / folder, folder)
    parts = {key: group.hexdigest() for key, group in groups.items()}
    digest = hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).digest()
    return digest, parts, manifest


def build_digest(root):
    return _build(root.resolve())[0]


def public_notes(raw):
    entries = json.loads(raw.decode("utf-8-sig"))
    if not isinstance(entries, list):
        raise ValueError("updates.json 목록을 확인하세요.")
    for item in entries:
        if (not isinstance(item, dict) or set(item) != {"ko", "en"} or
                not all(isinstance(lines, list) and 1 <= len(lines) <= 6 and
                        all(isinstance(line, str) and line.strip() and len(line) <= 160 for line in lines)
                        for lines in item.values()) or len(item["ko"]) != len(item["en"])):
            raise ValueError("updates.json의 한국어·영어 공개 안내를 확인하세요.")
    return entries


def _automatic(parts, old):
    keys = [key for key in AREAS if parts.get(key) != old.get(key)]
    ko = ", ".join(AREAS[k][0] for k in keys) or "AeroDT"
    en = ", ".join(AREAS[k][1] for k in keys) or "AeroDT"
    return {"ko": [ko + " 업데이트"], "en": [en + " update"]}


def _series_notes(notes):
    indexed = [(hashlib.sha256(json.dumps(item, sort_keys=True).encode()).digest(), item) for item in notes]
    marker = _SERIES_START.get(BASE)
    start = next((i for i, (key, _) in enumerate(indexed) if key.hex() == marker), 0)
    return indexed[start:]


def register_release(root, port=8766):
    """Count each new published note, or one unannotated build. Keep per-port test runs isolated."""
    root = root.resolve()
    digest, parts, raw = _build(root)
    try:
        notes = public_notes(raw)
    except ValueError as error:
        # A broken translation must not prevent a server from coming back online.
        print(f"updates.json: {error}. 자동 업데이트 내역을 사용합니다.", flush=True)
        notes = []
    from data.simulation.storage_layout import host_workspace
    settings = host_workspace(root) / "settings"
    settings.mkdir(exist_ok=True, parents=True)
    day = datetime.now(timezone(timedelta(hours=9))).date().isoformat()
    with closing(sqlite3.connect(settings / f"web_release_{port}.sqlite3")) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS release(base TEXT PRIMARY KEY, digest BLOB, patch INTEGER)")
        db.execute("CREATE TABLE IF NOT EXISTS release_parts(base TEXT PRIMARY KEY, parts TEXT NOT NULL)")
        db.execute("""CREATE TABLE IF NOT EXISTS release_history(
            base TEXT, patch INTEGER, day TEXT, note TEXT, note_hash BLOB,
            PRIMARY KEY(base, patch), UNIQUE(base, note_hash))""")
        row = db.execute("SELECT digest,patch FROM release WHERE base=?", (BASE,)).fetchone()
        patch = row[1] if row else -1
        if not row or row[0] != digest:
            previous = db.execute("SELECT parts FROM release_parts WHERE base=?", (BASE,)).fetchone()
            seen = {key for key, in db.execute("SELECT note_hash FROM release_history WHERE base=?", (BASE,))}
            pending = []
            for key, item in _series_notes(notes):
                if key not in seen:
                    pending.append((key, item))
                    seen.add(key)
            if not pending:
                pending.append((None, _automatic(parts, json.loads(previous[0]) if previous else {})))
            for key, item in pending:
                patch += 1
                db.execute("INSERT INTO release_history VALUES(?,?,?,?,?)",
                           (BASE, patch, day, json.dumps(item, ensure_ascii=False), key))
            db.execute("INSERT OR REPLACE INTO release_parts VALUES(?,?)", (BASE, json.dumps(parts)))
            db.execute("INSERT OR REPLACE INTO release VALUES(?,?,?)", (BASE, digest, patch))
        history = [dict(version=f"{base}.{number}", date=date, **json.loads(note))
                   for base, number, date, note in db.execute(
                       "SELECT base,patch,day,note FROM release_history ORDER BY rowid DESC LIMIT 20")]
        return f"{BASE}.{patch}", history


def release_version(root, port=8766):
    return register_release(root, port)[0]


def build_changed(root, port=8766):
    """Whether the files are no longer the build the server on this port last started with: an update that a
    restart would take up. Reads only, so asking never advances the version. None when nothing has been recorded."""
    from data.simulation.storage_layout import host_workspace
    location = host_workspace(root.resolve()) / "settings" / f"web_release_{port}.sqlite3"
    if not location.is_file():
        return None
    with closing(sqlite3.connect(f"file:{location.as_posix()}?mode=ro", uri=True)) as db:
        try:
            row = db.execute("SELECT digest,patch FROM release WHERE base=?", (BASE,)).fetchone()
        except sqlite3.Error:
            return None
    if row is None:
        return None
    return {"changed": bytes(row[0]) != build_digest(root), "version": f"{BASE}.{row[1]}"}


class ServerNotice:
    def __init__(self):
        self.clock = time.monotonic
        self.version = BASE + ".0"
        self.history = []
        self.deadline = None
        self.state = "ready"
        self.changed = asyncio.Event()

    def begin(self, action):
        if self.deadline is None:
            self.deadline = self.clock() + COUNTDOWN
            self.state = action
            self.changed.set()

    def snapshot(self):
        left = 0 if self.deadline is None else max(0, self.deadline - self.clock())
        return dict(version=self.version, state=self.state, remaining_ms=math.ceil(left * 1000))

    async def subscribe(self, socket):
        await socket.accept()
        incoming = asyncio.create_task(socket.receive())
        changed = asyncio.create_task(self.changed.wait())
        try:
            initial = self.snapshot()
            if initial["state"] == "ready" and socket.query_params.get("updates") == "1":
                initial["updates"] = self.history
            await socket.send_json(initial)
            if initial["state"] == "ready":
                await asyncio.wait((incoming, changed), return_when=asyncio.FIRST_COMPLETED)
                if not incoming.done():
                    await socket.send_json(self.snapshot())
            # No inbound commands. A client sending data loses its subscription.
            if (await incoming)["type"] != "websocket.disconnect":
                await socket.close(code=1008)
        except WebSocketDisconnect:
            pass
        finally:
            incoming.cancel()
            changed.cancel()
            await asyncio.gather(incoming, changed, return_exceptions=True)


class NoticeServer(uvicorn.Server):
    """Start the grace period on the ASGI loop, also for Windows event-thread requests."""
    pending = None
    release_listener = None

    async def shutdown(self, sockets=None):
        # Let the standby bind as soon as the listening sockets close, even if
        # draining old requests and saving the simulation takes several seconds.
        if self.release_listener:
            self.release_listener()
        await super().shutdown(sockets=sockets)

    def request_restart(self):
        self.pending = "restart"

    def handle_exit(self, sig, frame):
        if not self.started or self.pending or self.should_exit:
            return super().handle_exit(sig, frame)
        self.pending = "restart" if sig == signal.SIGTERM else "shutdown"

    async def on_tick(self, counter):
        if self.pending:
            notice = self.config.app.notice
            notice.begin(self.pending)
            if notice.clock() >= notice.deadline:
                self.should_exit = True
        return await super().on_tick(counter)
