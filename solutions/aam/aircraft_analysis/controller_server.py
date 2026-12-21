"""One local CPU slot, independent of the browser's connection and simulation clock."""
import json
import logging
import os
from pathlib import Path
import subprocess
import sys
import threading
from data.simulation.controller_queue import ControllerQueue
from .qualification import RUNS

log=logging.getLogger(__name__)


class ControllerServer:
    def __init__(self, hangar):
        self.hangar=hangar
        self.store=ControllerQueue(hangar.records.path)
        self.signal=threading.Event()
        self.closing=threading.Event()
        self.worker=self.child=self.notify=None

    def start(self):
        if self.worker and self.worker.is_alive():
            return
        self.closing.clear()
        self.worker=threading.Thread(target=self._loop,daemon=True,name="controller-queue")
        self.worker.start()

    def close(self):
        self.closing.set()
        self.signal.set()
        child=self.child
        if child and child.poll() is None:
            child.kill()
        if self.worker:
            self.worker.join(timeout=5)

    def status(self):
        data=self.store.list_for(self.hangar.owner.get())
        return dict(data,runs=RUNS,servers=[dict(name="AerODT · CPU 01",online=bool(
            self.worker and self.worker.is_alive() and not self.closing.is_set()),running=data["running"])])

    def enqueue(self,key):
        item=self.hangar.get(key)
        owner=self.hangar.owner.get()
        if not any(x["id"]==key for x in self.hangar.records.current(owner)):
            raise FileExistsError("최신 개정본을 열어 주세요.")
        ident=self.store.enqueue(owner,item)
        self.signal.set()
        return dict(id=ident,**self.status())

    def result(self,key):
        return self.store.result(self.hangar.owner.get(),key)

    def _loop(self):
        while not self.closing.is_set():
            try:
                if self.store.path.exists() and (job:=self.store.claim()):
                    self._execute(job)
                    continue
            except Exception:
                log.exception("Flight controller queue unavailable")
            self.signal.wait(15)
            self.signal.clear()

    def _execute(self,job):
        status="failed"
        result=None
        try:
            item=self.hangar.records.read(job["owner"],job["aircraft"])
            env={**os.environ,"OPENBLAS_NUM_THREADS":"1","MKL_NUM_THREADS":"1","OMP_NUM_THREADS":"1",
                 "PYTHONIOENCODING":"utf-8"}
            command=[sys.executable,"-u","-m","solutions.aam.aircraft_analysis.qualification"]
            with subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,env=env,
                    cwd=Path(__file__).resolve().parents[3],text=True,encoding="utf8",
                    creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0)) as child:
                self.child=child
                try:
                    if self.closing.is_set():
                        return
                    child.stdin.write(json.dumps(item["design"]))
                    child.stdin.close()
                    for line in child.stdout:
                        event=json.loads(line)
                        if "result" in event:
                            result=event["result"]
                        elif not self.store.update(job,progress=event):
                            return
                    if child.wait()==0 and result and result["runs"]==RUNS:
                        status="done"
                finally:
                    if child.poll() is None:
                        child.kill()
        except Exception:
            if not self.closing.is_set():
                log.exception("Controller study interrupted")
        finally:
            self.child=None
            if self.closing.is_set():
                self.store.update(job,status="queued")
        if self.closing.is_set() or not self.store.update(job,status=status,result=result):
            return
        mail="unavailable"
        if self.notify:
            try:
                mail=self.notify(job,result if status=="done" else None)
            except Exception:
                mail="failed"
                log.warning("Controller study notification failed")
        self.store.mail_status(job,mail)
