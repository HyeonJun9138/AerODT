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
# A note is known by the checksum of its words. These notes got other words after they had been published (26 December 2026:
# commas instead of middle dots): {published: as the file has it now}. They are not published a second time.
_REWORDED = {
    "ea297d6973e4eb1bcd8b5b6b8c7d70a3cad061c80fda0eba8a414e2b1b7af620":
        "049bfee90d5d5ec227f4ba348c1f44673275780a549b0db71b1229f17830dcee",
    "362585840d1e77f13ae5efaeba6031fb4dcb6662161fd3d4ff8a5a929624d5fa":
        "b9348c71374b0390d4505f2795b7c30885d796fbea4aaa8429aeb01bd6db9b0d",
    "5cac9471322adbb481ba5cfd671433121c069a1510f1ebf46ca223dd697423e1":
        "6005ad21108cb5141c3ed3a5029fb5754284b841f5c3261daa4ecf877df0ea66",
    "86dc41558f303bc42bb16f0e49ba496e38f40ee4a62f2af201166615fddc8a4e":
        "0820a71a5aee64c996ed0f78e5611733e8a11bf0338b88699ae2b24d2d7e004b",
    "9ce69941dc769b608ba802d3bba2e7f1a54a65cbec2f7fe8ef67b607c99a25bc":
        "ca39058cf43b16e7950f9ad2d52fdd6df4cbc5847b675204c5f8fdf78402a4b3",
    "ce7dd69359e80df6570b1de0b2ec3ec97ff639ee9971fa3250c1cadeb0f378b3":
        "3636695a5d4c496b027c5f3191a9f67ae3f389db1fd506be78cbe1286c1115d2",
    "1d8160524b325d7a1968d977fca895de0f06d5b5eae1de2ce155f7dcb14aacf4":
        "52e2898593ea8039e93a3985761b6ca6026af14b16c2e7ea35abd8e191a704d2",
    "6f338372cc96723be2b08350cffd3e84975d2921de04bf2d44cdf8b35e70ca53":
        "cdfb44585d728e1e7792e9061649a9ace544dadca3955fba75a2b8cfb963594b",
}
COUNTDOWN = 10
CHANNEL = "/ws/server-notice"


# Only these public labels and the reviewed bilingual notes may leave the server.
# Paths, private development logs and identifiers are never release notes.
NOTES = "configs/simulation_host/updates.json"
AREAS = {
    "models": ("기체와 시뮬레이션 모델", "Aircraft and simulation models"),
    "scene": ("지도와 3D 화면", "Maps and 3D scenes"),
    "drone": ("비행 시뮬레이션", "Flight Simulation"),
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
                        ("engine/", "engine"), ("foundation/", "engine")):
        if name.startswith(prefix):
            return key
    return "host"


def _build(root):
    """Fingerprint shipped inputs including models and settings, never the running workspace."""
    groups = {}
    manifest = b"[]"
    folders = ("foundation", "engine", "solutions", "models", "intelligence", "visualization",
               "communication", "platform", "configs",
               "data/python", "data/settings", "data/simulation", "data/include", "data/src",
               "data/ingestion", "data/imagery", "data/reports", "data/terrain", "third_party")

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
            raise ValueError("updates.json의 한국어와 영어 공개 안내를 확인하세요.")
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
            now = {hashlib.sha256(json.dumps(item, sort_keys=True).encode()).hexdigest(): item for item in notes}
            for old, new in _REWORDED.items():
                if new in now:
                    db.execute("UPDATE release_history SET note=? WHERE note_hash=?",
                               (json.dumps(now[new], ensure_ascii=False), bytes.fromhex(old)))
            seen = {key for key, in db.execute("SELECT note_hash FROM release_history WHERE base=?", (BASE,))}
            seen |= {bytes.fromhex(new) for old, new in _REWORDED.items() if bytes.fromhex(old) in seen}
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
