"""Four-digit development gate for unreleased workspaces. Separate from account sign-in."""
import asyncio
from getpass import getpass
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import time

from user_application.apps.simulation_host.provision import password_digest


def configure(path, pin):
    if not isinstance(pin,str) or not re.fullmatch(r"[0-9]{4}",pin):
        raise ValueError("Enter four digits.")
    path = Path(path)
    salt = secrets.token_hex(16)
    data = {"salt":salt,"scrypt":password_digest(pin,salt)}
    path.parent.mkdir(parents=True,exist_ok=True)
    tmp = path.with_suffix(".pending")
    tmp.write_text(json.dumps(data),encoding="utf-8")
    tmp.chmod(0o600)
    os.replace(tmp,path)


class ResearchPin:
    def __init__(self,path):
        self.path = Path(path)
        self.grants = {}
        self.attempts = {}
        self.limit = asyncio.Semaphore(1)

    def valid(self,key):
        if key and self.grants.get(key,0)>time.monotonic():
            self.grants[key] = time.monotonic()+1800
            return True
        self.grants.pop(key,None)
        return False

    def lock(self, key):
        self.grants.pop(key, None)

    def compare(self,pin):
        try:
            data = json.loads(self.path.read_text(encoding="utf-8-sig"))
            return hmac.compare_digest(password_digest(pin,data["salt"]),data["scrypt"])
        except (OSError,ValueError,KeyError,TypeError):
            return False

    async def check(self,key,source,pin):
        if not self.path.is_file():
            return 503
        if not key or not isinstance(pin,str) or not re.fullmatch(r"[0-9]{4}",pin):
            return 403
        async with self.limit:
            now = time.monotonic()
            self.attempts = {k:[t for t in values if now-t<60]
                             for k,values in self.attempts.items() if values and now-values[-1]<60}
            self.grants = {k:t for k,t in self.grants.items() if t>now}
            bucket = self.attempts.setdefault(source,[])
            if len(bucket)>=5:
                return 429
            if await asyncio.to_thread(self.compare,pin):
                self.grants[key] = now+1800
                return 200
            bucket.append(now)
            return 403


if __name__=="__main__":
    from data.simulation.storage_layout import operator_workspace
    default = operator_workspace(Path(__file__).resolve().parents[3]) / "settings/research_pin.json"
    configure(os.getenv("AERODT_RESEARCH_PIN_FILE",default),getpass("Research PIN (4 digits) "))
