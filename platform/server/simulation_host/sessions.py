"""Bounded, process-local browser logins. Only password verifiers are durable."""

import asyncio
from collections import deque
from dataclasses import dataclass, field
import secrets
import time

from user_application.apps.simulation_host.provision import password_digest


@dataclass
class Login:
    username: str
    profile: str
    deadline: float
    operator: str
    visit: str = field(default_factory=lambda: secrets.token_hex(24))
    revoked: asyncio.Event = field(default_factory=asyncio.Event)
    slots: dict[str, str] = field(default_factory=dict)
    timer: asyncio.TimerHandle | None = None
    master: bool = False
    network_master: bool = False

    def bind(self, slot):
        for handle, bound in self.slots.items():
            if bound == slot:
                return handle
        if len(self.slots) >= 128:
            raise ValueError("Too many tab handles")
        handle = secrets.token_hex(16)
        self.slots[handle] = slot
        return handle


class Busy(Exception):
    """Too many authentication attempts."""


class Logins:
    def __init__(self, accounts, lifetime, *, clock=time.monotonic, on_revoke=None):
        self.accounts = accounts
        self.lifetime = lifetime
        self.clock = clock
        self.on_revoke = on_revoke
        self.active = {}
        self.attempts = deque()
        self.verifiers = asyncio.Semaphore(2)
        self.dummy = {"salt": secrets.token_hex(16), "scrypt": secrets.token_hex(32)}

    def find(self, token):
        session = self.active.get(token)
        if session and self.clock() >= session.deadline:
            self.revoke(token)
            return None
        return session

    def revoke(self, token):
        session = self.active.pop(token, None)
        if session:
            session.timer.cancel()
            session.revoked.set()
            if self.on_revoke:
                self.on_revoke(session)

    def close(self):
        for token in list(self.active):
            self.revoke(token)

    def throttle(self, username):
        now = self.clock()
        while self.attempts and self.attempts[0][0] <= now - 60:
            self.attempts.popleft()
        if len(self.attempts) >= 60 or sum(key == username for _, key in self.attempts) >= 8:
            raise Busy()
        self.attempts.append((now, username))

    async def authenticate(self, username, password, profile, previous, *, member=None):
        user = member or self.accounts.get(username, self.dummy)
        async with self.verifiers:
            digest = await asyncio.to_thread(password_digest, password, user["salt"])
        if not secrets.compare_digest(user["scrypt"], digest) or user is self.dummy:
            return None
        return self.open(username, user["id"], profile, previous)

    def drop_user(self, username):
        for token in [key for key, value in self.active.items() if value.username == username]:
            self.revoke(token)

    def open(self, username, operator, profile, previous):
        self.revoke(previous)
        other = [key for key, session in self.active.items() if session.username == username]
        if len(other) >= 8:
            self.revoke(other[0])
        token = secrets.token_urlsafe(32)
        session = Login(username, profile, self.clock() + self.lifetime, operator)
        session.timer = asyncio.get_running_loop().call_later(self.lifetime, self.revoke, token)
        self.active[token] = session
        return token
