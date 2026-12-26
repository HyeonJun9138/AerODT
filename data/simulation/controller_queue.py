"""A durable FIFO per installation. Never expose another owner's study or aircraft."""
from contextlib import closing, suppress
import json
import secrets
import sqlite3
import time


class ControllerQueue:
    def __init__(self, path):
        self.path = path

    def open(self):
        self.path.parent.mkdir(parents=True,exist_ok=True)
        db=sqlite3.connect(self.path,timeout=5)
        db.row_factory=sqlite3.Row
        db.execute("""CREATE TABLE IF NOT EXISTS controller_study(
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, aircraft TEXT NOT NULL, name TEXT NOT NULL,
            revision INTEGER NOT NULL, status TEXT NOT NULL, created REAL NOT NULL,
            started REAL, touched REAL, lease TEXT, progress TEXT, result TEXT, mail TEXT, model TEXT)""")
        if not any(column["name"]=="model" for column in db.execute("PRAGMA table_info(controller_study)")):
            with suppress(sqlite3.OperationalError):  # studies from before 26 December 2026; another connection may be faster
                db.execute("ALTER TABLE controller_study ADD COLUMN model TEXT")
        db.execute("""CREATE INDEX IF NOT EXISTS studies_by_owner ON controller_study(owner,created)""")
        return db

    def enqueue(self,owner,item):
        if not owner:
            raise PermissionError
        with closing(self.open()) as db,db:
            db.execute("BEGIN IMMEDIATE")
            pending=db.execute("""SELECT id, aircraft FROM controller_study WHERE owner=?
                AND status IN ('queued','running')""",(owner,)).fetchall()
            for row in pending:
                if row["aircraft"]==item["id"]:
                    return row["id"]
            if len(pending)>=4:
                raise BlockingIOError("진행 중인 요청이 끝나면 다시 시도하세요.")
            key=secrets.token_hex(12)
            db.execute("""INSERT INTO controller_study(id,owner,aircraft,name,revision,status,created)
                VALUES(?,?,?,?,?,'queued',?)""",(key,owner,item["id"],item["design"]["name"],item["revision"],time.time()))
            return key

    def claim(self):
        with closing(self.open()) as db,db:
            db.execute("BEGIN IMMEDIATE")
            now=time.time()
            db.execute("""UPDATE controller_study SET status='queued',lease=NULL,progress=NULL
                           WHERE status='running' AND touched<?""",(now-90,))
            if db.execute("SELECT 1 FROM controller_study WHERE status='running'").fetchone():
                return
            row=db.execute("""SELECT * FROM controller_study WHERE status='queued' ORDER BY rowid LIMIT 1""").fetchone()
            if row:
                lease=secrets.token_hex(12)
                db.execute("""UPDATE controller_study SET status='running',lease=?,started=?,touched=?
                              WHERE id=?""",(lease,now,now,row["id"]))
                return dict(row,lease=lease)

    def update(self,job,*,progress=None,result=None,status="running"):
        with closing(self.open()) as db,db:
            return db.execute("""UPDATE controller_study SET status=?,touched=?,progress=COALESCE(?,progress),result=?
                      WHERE id=? AND lease=? AND status='running'""",
                      (status,time.time(),json.dumps(progress) if progress else None,
                       json.dumps(result,allow_nan=False) if result else None,job["id"],job["lease"])).rowcount>0

    def fly_with(self,job,model):
        """The aerodynamic model of this study: {"source", "stamp"}."""
        with closing(self.open()) as db,db:
            db.execute("UPDATE controller_study SET model=? WHERE id=? AND lease=?",(json.dumps(model),job["id"],job["lease"]))

    def mail_status(self,job,status):
        with closing(self.open()) as db,db:
            db.execute("UPDATE controller_study SET mail=? WHERE id=? AND lease=?",(status,job["id"],job["lease"]))

    def result(self,owner,key):
        with closing(self.open()) as db:
            row=db.execute("""SELECT result,aircraft FROM controller_study
                WHERE owner=? AND id=? AND status='done'""",(owner,key)).fetchone()
            if not row:
                raise LookupError
            return dict(aircraft=row["aircraft"],report=json.loads(row["result"]))

    def list_for(self,owner):
        if not owner:
            raise PermissionError
        with closing(self.open()) as db:
            db.execute("BEGIN")
            current=db.execute("""SELECT id,status,started,progress FROM controller_study
                WHERE status IN ('running','queued') ORDER BY status DESC,rowid""").fetchall()
            times=db.execute("""SELECT touched-started FROM controller_study WHERE status='done'
                                ORDER BY touched DESC LIMIT 8""").fetchall()
            estimate=int(sum(r[0] for r in times)/len(times)) if times else 135
            estimate=max(1,estimate)
            ahead={}
            wait=0
            for pos,row in enumerate(current):
                p=json.loads(row["progress"] or '{}')
                remaining=estimate
                if p.get("completed",0)>2:
                    elapsed=max(0,time.time()-row["started"])
                    remaining=max(1,round(elapsed*(p["total"]/p["completed"]-1)))
                wait+=remaining
                ahead[row["id"]]=dict(position=pos+1,eta=wait)
            jobs=[]
            for row in db.execute("""SELECT id,aircraft,name,revision,created,status,progress,touched,mail,model
                    FROM controller_study WHERE owner=? ORDER BY rowid DESC LIMIT 24""",(owner,)):
                jobs.append({**row,"progress":json.loads(row["progress"] or '{}'),**ahead.get(row["id"],{})})
            return dict(jobs=jobs,queued=sum(r["status"]=="queued" for r in current),
                        running=any(r["status"]=="running" for r in current),estimate=estimate,wait=wait)
