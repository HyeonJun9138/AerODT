"""A portal's member identities, temporary mail proofs and fixed seat assignments."""

from contextlib import closing, contextmanager
import hashlib
import secrets
import sqlite3
import time


def _ticket(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class Members:
    def __init__(self, path, seats, *, clock=time.time):
        self.path = path
        self.clock = clock
        self.seats = tuple(seats) if seats is not None else None
        path.parent.mkdir(parents=True, exist_ok=True)
        with self._write() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS members(
                email TEXT PRIMARY KEY, name TEXT NOT NULL, seat TEXT UNIQUE NOT NULL,
                salt TEXT NOT NULL, verifier TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS challenges(
                email TEXT PRIMARY KEY, name TEXT NOT NULL, proof TEXT UNIQUE NOT NULL,
                stage TEXT NOT NULL, expires INTEGER NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS masters(
                email TEXT PRIMARY KEY REFERENCES members(email),
                initial_salt TEXT, initial_verifier TEXT)""")

    @contextmanager
    def _write(self):
        with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    def find(self, email):
        with closing(sqlite3.connect(self.path)) as db:
            row = db.execute("""SELECT m.name,m.seat,m.salt,m.verifier,a.email,a.initial_salt,a.initial_verifier
                FROM members m LEFT JOIN masters a ON a.email=m.email WHERE m.email=?""", (email,)).fetchone()
        if row and (self.seats is None or row[1] in self.seats):
            return dict(name=row[0], id=row[1], salt=row[2], scrypt=row[3], master=row[4] is not None,
                        initial=dict(salt=row[5], scrypt=row[6]) if row[6] else None)
        return None

    def directory(self):
        with closing(sqlite3.connect(self.path)) as db:
            rows = db.execute("""SELECT m.email,m.name,m.seat,m.salt,a.email IS NOT NULL,
                                  a.initial_verifier IS NOT NULL FROM members m
                                  LEFT JOIN masters a ON a.email=m.email ORDER BY 5 DESC,m.email""").fetchall()
        return rows

    def remove_member(self, email, seat, salt):
        with self._write() as db:
            deleted = db.execute("""DELETE FROM members WHERE email=? AND seat=? AND salt=?
                                AND NOT EXISTS (SELECT 1 FROM masters WHERE email=?)""",
                                 (email, seat, salt, email))
            if not deleted.rowcount:
                return False
            db.execute("DELETE FROM challenges WHERE email=?", (email,))
            return True

    def start_setup(self, email, initial):
        """Only a fresh account can receive a short-lived password-change ticket."""
        token = secrets.token_urlsafe(32)
        with self._write() as db:
            row = db.execute("""SELECT m.name FROM members m JOIN masters a ON a.email=m.email
                                WHERE m.email=? AND a.initial_verifier=?""", (email, initial)).fetchone()
            if not row:
                return None
            db.execute("INSERT OR REPLACE INTO challenges VALUES(?,?,?,?,?)",
                       (email, row[0], _ticket(token), "setup", int(self.clock()) + 600))
        return token

    def rotate(self, email, salt, verifier):
        with self._write() as db:
            changed = db.execute("""UPDATE members SET salt=?,verifier=? WHERE email=? AND salt=?
                     AND email IN (SELECT email FROM masters WHERE initial_verifier IS NULL)""",
                     (verifier["salt"], verifier["scrypt"], email, salt))
            if changed.rowcount:
                db.execute("DELETE FROM challenges WHERE email=?", (email,))
            return bool(changed.rowcount)

    def issue(self, email, name, code, *, reset):
        return self._issue(email, name, code, reset=reset) is not None

    def issue_recovery(self, email, code):
        """Return the stored greeting name only when the reset proof was issued."""
        return self._issue(email, "", code, reset=True)

    def _issue(self, email, name, code, *, reset):
        """Do not change an account until the recipient has proved control of the email."""
        now = int(self.clock())
        with self._write() as db:
            db.execute("DELETE FROM challenges WHERE expires <= ?", (now,))
            member = db.execute("SELECT name FROM members WHERE email=?", (email,)).fetchone()
            if db.execute("SELECT 1 FROM masters WHERE email=?", (email,)).fetchone():
                return None  # Never give a privileged account a developer mailbox preview.
            if bool(member) != reset:
                return None
            recipient = member[0] if reset else name
            db.execute("INSERT OR REPLACE INTO challenges VALUES(?,?,?,?,?)",
                       (email, recipient, _ticket(code), "mail", now + 900))
            return recipient

    def change_pending(self, proof, *, local_setup=False):
        with closing(sqlite3.connect(self.path, timeout=5)) as db:
            return db.execute("SELECT 1 FROM challenges WHERE proof=? AND stage IN ('set',?) AND expires>?",
                              (_ticket(proof), 'setup' if local_setup else 'set', int(self.clock()))).fetchone() is not None

    def exchange(self, email, code):
        """A used mail code can only mint one password-setting session."""
        proof = secrets.token_urlsafe(32)
        now = int(self.clock())
        with self._write() as db:
            updated = db.execute("""UPDATE challenges SET proof=?, stage='set', expires=?
                WHERE email=? AND stage='mail' AND proof=? AND expires>?""",
                                 (_ticket(proof), now + 600, email, _ticket(code), now))
            return proof if updated.rowcount else None

    def complete(self, proof, verifier, *, local_setup=False):
        with self._write() as db:
            row = db.execute("""SELECT email,name,stage FROM challenges
                WHERE proof=? AND stage IN ('set',?) AND expires>?""",
                (_ticket(proof), 'setup' if local_setup else 'set', int(self.clock()))).fetchone()
            if not row:
                return None
            email, name, stage = row
            if stage == "setup":
                updated = db.execute("""UPDATE masters SET initial_salt=NULL, initial_verifier=NULL
                                       WHERE email=? AND initial_verifier IS NOT NULL""", (email,))
                if not updated.rowcount:
                    return None
            changed = db.execute("UPDATE members SET salt=?, verifier=? WHERE email=?",
                                 (verifier["salt"], verifier["scrypt"], email))
            if not changed.rowcount:
                db.execute("INSERT INTO members VALUES(?,?,?,?,?)",
                           (email, name, self._seat(db), verifier["salt"], verifier["scrypt"]))
            db.execute("DELETE FROM challenges WHERE email=?", (email,))
            return email

    def _seat(self, db):
        if self.seats is None:
            return "w" + secrets.token_hex(8)
        taken = {r[0] for r in db.execute("SELECT seat FROM members")}
        seat = next((s for s in self.seats if s not in taken), None)
        if not seat:
            raise OverflowError("No available operator seat")
        return seat

    def enroll(self, email, name, verifier, *, master=False, initial=None, first_master=False):
        """A member who chose a password while joining is added at once (2026-12-16, the owner's decision).

        False when the address is a member's already: joining never changes an account. The address is not
        proved by mail here, so it is a name to sign in with; recovery still proves it (issue, exchange, complete).
        """
        with self._write() as db:
            if first_master and (not master or self.seats is not None or db.execute("SELECT 1 FROM masters").fetchone()):
                return False
            if db.execute("SELECT 1 FROM members WHERE email=?", (email,)).fetchone():
                return False
            db.execute("INSERT INTO members VALUES(?,?,?,?,?)",
                       (email, name, self._seat(db), verifier["salt"], verifier["scrypt"]))
            if master:
                db.execute("INSERT INTO masters VALUES(?,?,?)",
                           (email, initial["salt"] if initial else None, initial["scrypt"] if initial else None))
            # A recovery or an old enrollment by mail that was on its way for this address is void.
            db.execute("DELETE FROM challenges WHERE email=?", (email,))
            return True
