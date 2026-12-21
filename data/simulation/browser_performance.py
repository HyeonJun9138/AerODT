"""Bounded, local development log. No account identifiers or authorization material."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import threading
import time


class BrowserPerformance:
    # Session summaries and five-second samples have independent hard bounds.
    KEEP_SECONDS = 24 * 3600
    CONNECTIONS = 240
    SAMPLES = 60000

    def __init__(self, path: Path, *, clock=time.time):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        self.clock = clock
        self.lock = threading.Lock()
        self.next_trim = 0
        with closing(self._open()) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS connections (
                    id TEXT PRIMARY KEY, login TEXT NOT NULL, opened REAL NOT NULL, seen REAL NOT NULL,
                    ended REAL, ip TEXT NOT NULL, kind TEXT NOT NULL, device TEXT NOT NULL,
                    os TEXT NOT NULL, browser TEXT NOT NULL, enabled INTEGER NOT NULL, latest TEXT);
                CREATE INDEX IF NOT EXISTS connections_seen ON connections(seen);
                CREATE TABLE IF NOT EXISTS samples (
                    id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
                    seen REAL NOT NULL, payload TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS samples_seen ON samples(seen);
                CREATE INDEX IF NOT EXISTS samples_by_connection ON samples(id,seen);
                CREATE TABLE IF NOT EXISTS host_load (
                    minute INTEGER PRIMARY KEY, cpu REAL, memory REAL, disk REAL, process_bytes INTEGER,
                    logins INTEGER NOT NULL DEFAULT 0);
            """)
            now = self.clock()
            # The desktop portal owns logins for just this process lifetime.
            db.execute("UPDATE connections SET ended=seen WHERE ended IS NULL")
            self._trim(db, now)

    def _open(self):
        db = sqlite3.connect(self.path, timeout=1)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    def _trim(self, db, now, *, new=False):
        if new:
            db.execute("DELETE FROM connections WHERE id IN (SELECT id FROM connections "
                       "ORDER BY seen DESC, rowid DESC LIMIT -1 OFFSET ?)", (self.CONNECTIONS,))
        if now < self.next_trim:
            return
        db.execute("DELETE FROM connections WHERE seen <= ?", (now-self.KEEP_SECONDS,))
        db.execute("DELETE FROM samples WHERE seen <= ?", (now-self.KEEP_SECONDS,))
        db.execute("DELETE FROM host_load WHERE minute<=?", (int((now-self.KEEP_SECONDS)//60),))
        self.next_trim = now + 60

    def expire(self):
        with self.lock, closing(self._open()) as db, db:
            self._trim(db, self.clock())

    def record(self, identity, login, environment, sample=None):
        with self.lock, closing(self._open()) as db, db:
            now = self.clock()
            payload = json.dumps(sample, separators=(",", ":"), allow_nan=False) if sample else None
            changed = db.execute("UPDATE connections SET seen=?, ip=?, latest=? WHERE id=? AND ended IS NULL",
                                 (now, environment["ip"], payload, identity)).rowcount
            if not changed:
                db.execute("INSERT INTO connections VALUES (?,?,?,?,NULL,?,?,?,?,?,?,?)",
                           (identity, login, now, now, environment["ip"], environment["kind"],
                            environment["device"], environment["os"], environment["browser"],
                            environment["enabled"], payload))
                if identity == login:
                    db.execute("""INSERT INTO host_load(minute,logins) VALUES(?,1)
                                  ON CONFLICT(minute) DO UPDATE SET logins=logins+1""", (int(now//60),))
            if payload:
                cursor = db.execute("INSERT INTO samples VALUES (?,?,?)", (identity, now, payload))
                # Implicit rowids increase in insertion order. Earlier expiry may
                # leave holes, so this is an upper bound even under burst traffic.
                if cursor.lastrowid > self.SAMPLES:
                    db.execute("DELETE FROM samples WHERE rowid<=?", (cursor.lastrowid-self.SAMPLES,))
            self._trim(db, now, new=not changed)

    def sample_host(self, cpu, memory, disk, process_bytes):
        with self.lock, closing(self._open()) as db, db:
            now = self.clock()
            self._trim(db, now)
            db.execute("""INSERT INTO host_load(minute,cpu,memory,disk,process_bytes) VALUES(?,?,?,?,?)
                          ON CONFLICT(minute) DO UPDATE SET cpu=excluded.cpu,memory=excluded.memory,
                          disk=excluded.disk,process_bytes=excluded.process_bytes""",
                       (int(now//60), cpu, memory, disk, process_bytes))

    def host_summary(self):
        with self.lock, closing(self._open()) as db, db:
            since = self.clock() - self.KEEP_SECONDS
            values = [dict(row) for row in db.execute(
                "SELECT * FROM host_load WHERE minute>? ORDER BY minute", (int(since//60),))]
            return {"history": values, "samples": db.execute(
                "SELECT count(*) FROM samples WHERE seen>?", (since,)).fetchone()[0],
                "connections": db.execute(
                "SELECT count(*) FROM connections WHERE seen>?", (since,)).fetchone()[0]}

    def end(self, login):
        with self.lock, closing(self._open()) as db, db:
            db.execute("UPDATE connections SET ended=? WHERE login=? AND ended IS NULL", (self.clock(), login))

    def read(self, identity=None, before=None):
        with self.lock, closing(self._open()) as db, db:
            now = self.clock()
            self._trim(db, now)
            records = []
            for row in db.execute("SELECT id,opened,seen,ended,ip,kind,device,os,browser,enabled,latest "
                                  "FROM connections WHERE seen>? ORDER BY seen DESC,rowid DESC LIMIT ?",
                                  (now-self.KEEP_SECONDS, self.CONNECTIONS)):
                entry = dict(row)
                entry["enabled"] = bool(row["enabled"])
                entry["latest"] = json.loads(row["latest"]) if row["latest"] else None
                records.append(entry)
            result = {"version": 1, "now": now, "connections": records}
            if identity:
                rows = db.execute("SELECT seen,payload FROM samples WHERE id=? AND seen>? AND seen<? "
                                  "ORDER BY seen DESC LIMIT 121",
                                  (identity, now-self.KEEP_SECONDS, before if before is not None else now+1)).fetchall()
                result["older"] = len(rows) > 120
                result["samples"] = list(reversed([{"seen": r["seen"], **json.loads(r["payload"])} for r in rows[:120]]))
            return result
