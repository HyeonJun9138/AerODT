"""Operator-installed DESAIN and AVL. API input never selects programs, paths or filenames."""
from contextlib import contextmanager
from pathlib import Path
import json
import os
import subprocess
import tempfile
from time import monotonic
from threading import BoundedSemaphore
from data.simulation.storage_layout import operator_workspace
from models.packages.electric_lab.design import design, report

ROOT=Path(__file__).resolve().parents[3]
RUNNER=ROOT/"intelligence/training/flight_lab/desain_runner.py"
# Who worked out a lattice solution, and how. Solutions of another engine are not used again.
LATTICE="AVL 3.52, body reduced after Munk"
_GATE=BoundedSemaphore(1)


def deployment_settings():
    return operator_workspace(ROOT) / "settings/flight_lab.json"


def installation():
    try:
        config=deployment_settings()
        files=json.loads(config.read_text(encoding="utf-8-sig")) if config.is_file() else {}
        home=Path(os.environ.get("AERODT_DESAIN_ROOT",files.get("desain","")))
        python=Path(os.environ.get("AERODT_DESAIN_PYTHON",files.get("python","")))
        if home.is_absolute() and python.is_absolute() and all(f.is_file() for f in (
                python, RUNNER,home/"uni_env.py",home/"acgen.py",home/"bin/avl352.exe",
                home/"final_model/desain_ai.zip")):
            return home,python
    except (OSError,ValueError,TypeError,AttributeError):
        pass
    return None


def _solve(command, work, env, payload, progress):
    checking = "verify" in payload
    phase = "verify" if checking else "generate"
    total = len(payload["verify"]) if checking else 11 if payload.get("optimize") else 1
    completed = work/"completed"
    completed.write_bytes(b"")
    previous = 0
    if progress:
        progress(dict(phase=phase,completed=0,total=total))
    # A single private job has at most eleven evaluations per phase. The AVL
    # subprocess may be silent for seconds, so don't block on its stdout.
    # UniEnv stages every input-directory file for AVL. Windows denies a
    # second open on the ephemeral stdin handle, so keep that handle outside.
    with tempfile.TemporaryFile() as request:
        request.write(json.dumps(dict(payload, report_progress=bool(progress))).encode())
        request.seek(0)
        with subprocess.Popen(command,cwd=work,env=env,stdin=request,stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0)) as proc:
            deadline = monotonic()+95.
            try:
                while True:
                    remaining = deadline-monotonic()
                    if remaining <= 0:
                        raise subprocess.TimeoutExpired(command,95)
                    try:
                        proc.wait(timeout=min(.22,remaining) if progress else remaining)
                    except subprocess.TimeoutExpired:
                        pass
                    if progress:
                        # Only fully flushed lines enter the preview. The final
                        # selection still comes from the re-evaluated solver.
                        rows=completed.read_bytes().split(b"\n")[:-1]
                        while previous < min(total,len(rows)):
                            item=json.loads(rows[previous])
                            previous+=1
                            metrics=item.get("metrics") or {}
                            try:
                                current=design(item["design"])
                            except ValueError:
                                current=None
                            progress(dict(phase=phase,completed=previous,total=total,
                                          design=current,ld=metrics.get("ld"),score=metrics.get("score")))
                    if proc.returncode is not None:
                        break
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
            if proc.returncode:
                raise ValueError("DESAIN 해석 실패. 설치 상태와 기준 형상의 트림 조건을 확인하세요.")
    answer = work/"answer.json"
    result = json.loads(answer.read_text(encoding="utf8"))
    answer.unlink()
    return result


def _installed():
    pair=installation()
    if not pair:
        raise ValueError("이 서버에 DESAIN과 AVL이 설정되지 않았습니다.")
    return pair


@contextmanager
def _solver(pair,progress=None,patience_s=0.):
    """solve(payload) in the isolated interpreter, one shape at a time. A second one is refused after `patience_s`."""
    if not _GATE.acquire(timeout=patience_s):
        raise BlockingIOError("다른 형상을 해석하고 있습니다. 잠시 후 다시 시도하세요.")
    try:
        home,python=pair
        env={k:v for k,v in os.environ.items() if k.upper() in {
            "SYSTEMROOT","WINDIR","TEMP","TMP","PATH","LOCALAPPDATA","USERPROFILE","APPDATA","HOMEDRIVE","HOMEPATH"}}
        with tempfile.TemporaryDirectory(prefix="adt_avl_") as work:
            env.update(OMP_NUM_THREADS="1",OPENBLAS_NUM_THREADS="1",MKL_NUM_THREADS="1",TEMP=work,TMP=work)
            command=[str(python),"-I","-B","-X","utf8",str(RUNNER),str(home)]
            yield lambda payload: _solve(command,Path(work),env,payload,progress)
    except (subprocess.TimeoutExpired,OSError) as error:
        raise ValueError("AVL 실행 시간 또는 설치 위치를 확인하세요.") from error
    finally:
        _GATE.release()


def analyze(d,rho,optimize,progress=None):
    pair=_installed()
    r=report(d,rho)
    if not r["geometry"]["wing"] or "wing" in r["warnings"]:
        raise ValueError("AVL에는 유효한 주익 형상이 필요합니다.")
    # AVL looks at every new shape by itself, which takes less than a second: no reason to send somebody away.
    with _solver(pair,progress,patience_s=3.) as solve:
        values=solve(dict(design=d,report=r,optimize=optimize))
        if not values:
            raise ValueError("AVL이 이 조건에서 균형점을 찾지 못했습니다.")
        accepted=[(values[0]["metrics"],d)]
        verify=[]
        for item in values[1:]:
            try:
                x=design(item["design"])
            except ValueError:
                continue
            stats=report(x,rho)
            if stats["ready"]:
                verify.append((item["metrics"]["step"],dict(design=x,report=stats,optimize=False)))
        # Projecting DESAIN sections into the editable taper, CG and tail
        # ratios changes the AVL input. Score exactly the design a user saves.
        if verify:
            checked=solve(dict(verify=[case for _,case in verify]))
            for (step,case),metrics in zip(verify,checked,strict=True):
                if metrics:
                    accepted.append((dict(metrics,step=step),case["design"]))
    best,x=max(accepted,key=lambda a:(a[0]["feasible"],a[0]["score"],a[0]["ld"]))
    return dict(engine="DESAIN PPO + AVL" if optimize else "AVL",before=accepted[0][0],after=best,
                design=x,history=[a for a,_ in accepted],evaluations=len(values),verified=len(accepted))


def lattice(d):
    """AVL's `terms` and `modes` of a winged design at sea level, for solutions/aam/aircraft_analysis/aerodynamics.py.

    None when AVL finds no balance at the cruise speed. Waits while another shape is worked out. AVL always gets the report
    of the formulas (drag, inertia), so its own answer never comes back to it."""
    with _solver(_installed(),patience_s=100.) as solve:
        return solve(dict(design=d,report=report(d),lattice=True))
