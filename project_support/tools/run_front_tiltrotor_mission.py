"""Explicit native pilot mission; records observations without changing deployment defaults."""
from __future__ import annotations
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
from communication.python.native_pilot import NativePilotLibrary
from data.python.aerodt.data.run_logger import RunLogger


def run_mission(library: Path, hold: bool = False):
    waypoints=[(0,0,-30,2,0,8),(1500,0,-150,40,1,100),
               (4000,0,-150,40,1,100),(5000,0,-30,10,0,8),(5000,0,0,2,0,8)]
    pilot=NativePilotLibrary(library).create(waypoints,0,0)
    logger=RunLogger(ROOT/"data/workspace","front_tiltrotor_mission",
                     {"library_sha256":hashlib.sha256(library.read_bytes()).hexdigest(),
                      "waypoints":waypoints,"hold_requested":hold,"timeout_s":1400,
                      "physics_step_s":.004,"observation_step_s":.2})
    maximum_tilt=0; hold_at=None; held_until=0; held=False; hold_samples=0
    try:
        for index in range(7000):
            s=pilot.advance(.2,hold_at if index*.2 < held_until else None)
            maximum_tilt=max(maximum_tilt,s[10])
            if hold and not held and int(s[14])==3 and 500<5000-s[1]<700:
                hold_at=(s[1],s[2],s[3]); held_until=index*.2+30; held=True
            if hold_at is not None and index*.2<held_until: hold_samples+=1
            logger.log("observation","native route pilot",data={"state":list(s),
                        "surfaces":pilot.control_surfaces(),"actuators":pilot.actuator_observation(),"hold_active":index*.2<held_until,
                        "guidance":pilot.guidance_status()})
            if not all(math.isfinite(v) for v in s) or abs(s[3])>1000 or abs(s[8])>45 or abs(s[9])>45:
                raise RuntimeError('Mission left the declared physical research envelope')
            if s[16]: break
        report={"landed":bool(s[16] and s[13]),"maximum_actual_tilt_deg":maximum_tilt,
                "elapsed_s":s[0],"hold_samples":hold_samples,"final_state":list(s),
                "pass":bool(s[16] and s[13]) and maximum_tilt>=89 and (not hold or held)}
        logger.log("result","mission assessment",data=report)
        logger.finish("passed" if report["pass"] else "failed")
        (logger.run_dir/"acceptance.json").write_text(json.dumps(report,indent=2),encoding="utf-8")
        print(json.dumps({"run":str(logger.run_dir),**report}),flush=True)
        return report
    except Exception as exc:
        logger.finish("failed",str(exc)); print("FAILED_RUN="+str(logger.run_dir),flush=True); raise
    finally: pilot.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library",type=Path,required=True)
    parser.add_argument("--hold",action="store_true")
    args=parser.parse_args()
    raise SystemExit(0 if run_mission(args.library,args.hold)["pass"] else 1)
