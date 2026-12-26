"""Account-scoped immutable electric designs. Assets can be rebuilt for old flight replays."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import secrets
import sqlite3


class ElectricDesigns:
    def __init__(self, path):
        self.path = Path(path)

    def _open(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=4)
        db.row_factory = sqlite3.Row
        db.executescript("""
            CREATE TABLE IF NOT EXISTS electric_design (
                owner TEXT NOT NULL, id TEXT PRIMARY KEY, root TEXT NOT NULL,
                rev INTEGER NOT NULL, saved TEXT NOT NULL, spec TEXT NOT NULL,
                archived INTEGER NOT NULL DEFAULT 0, UNIQUE (owner, root, rev)
            );
            CREATE TABLE IF NOT EXISTS electric_test (
                owner TEXT NOT NULL, id TEXT NOT NULL, stamp TEXT NOT NULL,
                brief TEXT NOT NULL, PRIMARY KEY (owner, id, stamp)
            );
            CREATE TABLE IF NOT EXISTS electric_aero (
                shape_key TEXT PRIMARY KEY, stamp TEXT NOT NULL, engine TEXT NOT NULL, result TEXT NOT NULL
            );
        """)
        return db

    @staticmethod
    def _row(row):
        return dict(id=row["id"], root=row["root"], revision=row["rev"], saved=row["saved"],
                    design=json.loads(row["spec"]))

    def current(self, owner):
        if not owner or not self.path.is_file():
            return []
        with closing(self._open()) as db:
            rows = db.execute("""SELECT * FROM electric_design AS d
                WHERE owner = ? AND archived = 0 AND rev = (
                    SELECT MAX(rev) FROM electric_design WHERE owner=d.owner AND root=d.root
                ) ORDER BY saved DESC""", (owner,))
            return [self._row(r) for r in rows]

    def read(self, owner, ident):
        if not owner or not self.path.is_file():
            raise LookupError
        with closing(self._open()) as db:
            row = db.execute("SELECT * FROM electric_design WHERE owner=? AND id=?", (owner, ident)).fetchone()
            if not row:
                raise LookupError
            return self._row(row)

    def save(self, owner, spec, previous=None):
        if not owner:
            raise PermissionError
        ident = "lab_" + secrets.token_hex(12)
        root, rev = ident, 1
        with closing(self._open()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if previous:
                last = self._latest(db, owner, previous)
                root, rev = last["root"], last["rev"] + 1
            elif db.execute("""SELECT count(DISTINCT root) FROM electric_design
                            WHERE owner=? AND archived=0""", (owner,)).fetchone()[0] >= 100:
                raise ValueError("최대 100개를 보관합니다. 사용하지 않는 설계를 정리해 주세요.")
            stamp = datetime.now(timezone.utc).isoformat()
            db.execute("INSERT INTO electric_design (owner,id,root,rev,saved,spec) VALUES (?,?,?,?,?,?)",
                       (owner, ident, root, rev, stamp, json.dumps(spec, allow_nan=False)))
        return dict(id=ident, root=root, revision=rev, saved=stamp, design=spec)

    @staticmethod
    def _latest(db, owner, ident):
        row = db.execute("""SELECT * FROM electric_design WHERE owner=? AND root=(
                 SELECT root FROM electric_design WHERE owner=? AND id=?
             ) ORDER BY rev DESC LIMIT 1""", (owner, owner, ident)).fetchone()
        if not row:
            raise LookupError
        if row["id"] != ident or row["archived"]:
            raise FileExistsError("다른 창에서 이미 변경했습니다. 새 사본으로 저장하거나 다시 열어 주세요.")
        return row

    def archive(self, owner, ident):
        with closing(self._open()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            last = self._latest(db, owner, ident)
            db.execute("UPDATE electric_design SET archived=1 WHERE owner=? AND root=?", (owner, last["root"]))

    def record(self, owner, ident, brief):
        with closing(self._open()) as db, db:
            # Several quick runs may finish on one system-clock tick. Serialize
            # the read and insert so every owner/revision has a strict order.
            db.execute("BEGIN IMMEDIATE")
            last = db.execute("SELECT MAX(stamp) FROM electric_test WHERE owner=? AND id=?",
                              (owner, ident)).fetchone()[0]
            now = datetime.now(timezone.utc)
            if last:
                now = max(now, datetime.fromisoformat(last)+timedelta(microseconds=1))
            db.execute("INSERT INTO electric_test VALUES (?,?,?,?)",
                       (owner, ident, now.isoformat(timespec="microseconds"), json.dumps(brief, allow_nan=False)))
            db.execute("""DELETE FROM electric_test WHERE owner=? AND id=? AND stamp NOT IN
                (SELECT stamp FROM electric_test WHERE owner=? AND id=? ORDER BY stamp DESC LIMIT 20)
                """, (owner, ident, owner, ident))

    def tests(self, owner, ident):
        """The flights of every revision of this design, the latest first, each with the design it was flown with."""
        root = self.read(owner, ident)["root"]
        with closing(self._open()) as db:
            return [dict(saved=row["stamp"], revision=row["rev"], design=json.loads(row["spec"]), **json.loads(row["brief"]))
                    for row in db.execute("""SELECT t.stamp, t.brief, d.rev, d.spec FROM electric_test AS t
                        JOIN electric_design AS d ON d.owner=t.owner AND d.id=t.id
                        WHERE t.owner=? AND d.root=? ORDER BY t.stamp DESC""", (owner, root))]

    def revisions(self, owner, idents):
        """{id: row} of these designs, replaced and archived ones included."""
        if not owner or not self.path.is_file():
            return {}
        with closing(self._open()) as db:
            rows = (db.execute("SELECT * FROM electric_design WHERE owner=? AND id=?", (owner, ident)).fetchone()
                    for ident in set(idents))
            return {row["id"]: self._row(row) for row in rows if row}

    # What AVL has found, by shape. No owner: nobody's name or design is in it.

    def aerodynamics(self, shapes, engine):
        if not self.path.is_file():
            return {}
        with closing(self._open()) as db:
            rows = (db.execute("SELECT * FROM electric_aero WHERE shape_key=? AND engine=?", (shape, engine)).fetchone()
                    for shape in shapes)
            return {row["shape_key"]: dict(json.loads(row["result"]), stamp=row["stamp"]) for row in rows if row}

    def keep_aerodynamics(self, shape, stamp, engine, result):
        with closing(self._open()) as db, db:
            db.execute("INSERT OR REPLACE INTO electric_aero VALUES (?,?,?,?)", (shape, stamp, engine, result))
