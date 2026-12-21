"""Replay a fixed route through an explicit native model; keep every failed run."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT))
from communication.python.native_pilot import NativePilotLibrary,tuning_array
from data.python.aerodt.data.run_logger import RunLogger


def run(fixture,library,timeout=1800,name='transition_refinement'):
    route=json.loads(fixture.read_text(encoding='utf-8'))
    pilot=NativePilotLibrary(library).create(route['waypoints'],route['heading_deg'],route['landing_yaw_deg'],tuning_array(route['policy']))
    logger=RunLogger(ROOT/'data/workspace',name,dict(route,library=str(library),
        library_sha256=hashlib.sha256(library.read_bytes()).hexdigest(),physics_step_s=.004,observation_step_s=.5,
        pass_scope='Ordered mission completion, finite state and attitude below 45 deg; cruise quality is assessed separately.'))
    print('TRANSITION_RUN='+str(logger.run_dir),flush=True)
    first={};previous=-1;maximum_tilt=0;maximum_bank=0;maximum_pitch=0
    result={'pass':False}
    try:
        for i in range(math.ceil(timeout/.5)):
            state=pilot.advance(.5);index=int(state[14]);first.setdefault(str(index),state[0])
            logger.log('observation','physical route and actuators',data={
                'state':state,'actuators':pilot.actuator_observation(),'guidance':pilot.guidance_status()})
            maximum_tilt=max(maximum_tilt,state[10]);maximum_bank=max(maximum_bank,abs(state[9]));maximum_pitch=max(maximum_pitch,abs(state[8]))
            if index!=previous or i%400==0:
                print(round(state[0],1),'WP',index,'speed',round(state[12],2),'tilt',round(state[10],1),flush=True)
                previous=index
            if not all(math.isfinite(x) for x in state) or max(abs(state[8]),abs(state[9]))>=45:
                raise RuntimeError('Physical attitude outside existing research acceptance')
            if state[16]:
                result['pass']=bool(state[13]);break
    except Exception as exc:
        result['error']=str(exc)
    finally:
        state=pilot.advance(0)
        result.update(elapsed_s=state[0],waypoint_index=int(state[14]),waypoints=len(route['waypoints']),
            first_reached_at=first,max_tilt_deg=maximum_tilt,max_bank_deg=maximum_bank,max_pitch_deg=maximum_pitch,final_state=state)
        logger.log('result','physical route outcome',data=result)
        (logger.run_dir/'result.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
        logger.finish('passed' if result['pass'] else 'failed',result.get('error'))
        pilot.close()
    print(json.dumps(result),flush=True)
    return result


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--fixture',type=Path,required=True);p.add_argument('--library',type=Path,required=True)
    p.add_argument('--timeout',type=float,default=1800);p.add_argument('--name',default='transition_refinement')
    a=p.parse_args()
    raise SystemExit(0 if run(a.fixture,a.library,a.timeout,a.name)['pass'] else 1)
