"""Capture and retain a fixed hold point using native observed state only."""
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
from digital_twin.simulation.decision_policy import validate


def run(library,heading=45.,name='hold_capture_probe',lead_m=0.):
    unit=(math.cos(math.radians(heading)),math.sin(math.radians(heading)))
    waypoints=[(0,0,-50,2,0,1),(2000*unit[0],2000*unit[1],-50,8,0,8),
               (2000*unit[0],2000*unit[1],0,2,0,1)]
    policy=validate({})['pilot']
    pilot=NativePilotLibrary(library).create(waypoints,heading,heading,tuning_array(policy))
    logger=RunLogger(ROOT/'data/workspace',name,{'library':str(library),
        'library_sha256':hashlib.sha256(library.read_bytes()).hexdigest(),
        'heading_deg':heading,'waypoints':waypoints,'policy':policy,'observation_step_s':.5,
        'lead_m':lead_m,'scope':'Fixed hold on the observed track; 180 s capture, 120 s retarget, resume and land.'})
    print('HOLD_CAPTURE_RUN='+str(logger.run_dir),flush=True)
    first=None;target=None;retargeted=False;released=False;rows=[];samples=[];result={}
    try:
        while True:
            state=pilot.advance(.5,target)
            if first is None and int(state[14])==1 and math.hypot(state[1],state[2])>100 and math.hypot(*state[4:6])>7.5:
                first=state[0]
                target=[state[1]+lead_m*unit[0],state[2]+lead_m*unit[1],state[3]]
                logger.log('hold_started','Fixed point on the observed track',data={'time_s':state[0],'target':target})
            elif first is not None and not retargeted and state[0]-first>=180:
                target=[target[0]+30*unit[0],target[1]+30*unit[1],target[2]]
                retargeted=True;logger.log('hold_retargeted','One fixed 30 m target change',data={'time_s':state[0],'target':target})
            elif first is not None and not released and state[0]-first>=300:
                target=None;released=True;logger.log('hold_released','Resume original route',data={'time_s':state[0]})
            row={'state':state,'actuators':pilot.actuator_observation(),'guidance':pilot.guidance_status(),
                 'hold_target':None if target is None else list(target),'hold_elapsed_s':None if first is None else state[0]-first}
            logger.log('observation','Physical hold response',data=row);rows.append(row)
            if first is not None and not released:
                dt=state[0]-first
                error=math.dist(state[1:3],target[:2]);speed=math.hypot(*state[4:6]);vertical=abs(state[3]-target[2])
                along=(state[1]-target[0])*unit[0]+(state[2]-target[1])*unit[1]
                samples.append((dt,error,speed,vertical,state[4]*unit[0]+state[5]*unit[1],along))
            if state[16] or state[0]>1000:break
            if not all(math.isfinite(v) for v in state) or max(abs(state[8]),abs(state[9]))>45:
                raise RuntimeError('Physical attitude outside research acceptance')
        for stage,start,end in [('first',0,180),('retarget',180,300)]:
            a=[s for s in samples if start<=s[0]<end]
            late=[s for s in a if s[0]>=end-30]
            settle=next((s[0]-start for i,s in enumerate(a) if end-s[0]>=5 and all(x[1]<=1 and x[2]<=.25 for x in a[i:])),None)
            result[stage]={'maximum_horizontal_error_m':max(s[1] for s in a),
                'last_30s_maximum_error_m':max(s[1] for s in late),
                'last_30s_maximum_speed_mps':max(s[2] for s in late),
                'maximum_vertical_error_m':max(s[3] for s in a),'settling_s':settle,
                'overshoot_m':max(0.,max(s[5] for s in a)),
                'backward_speed_mps':max(0.,-min(s[4] for s in a))}
        result.update(hold_started_s=first,elapsed_s=state[0],landed=bool(state[13] and state[16]),
            maximum_attitude_deg=max(max(abs(r['state'][8]),abs(r['state'][9])) for r in rows))
        result['pass']=bool(result['landed'] and all(result[k]['settling_s'] is not None and result[k]['settling_s']<=60 and result[k]['last_30s_maximum_error_m']<1 and result[k]['last_30s_maximum_speed_mps']<.25 and result[k]['maximum_vertical_error_m']<1 for k in ('first','retarget')))
        if lead_m > 0:
            result['pass'] = result['pass'] and all(
                result[stage]['overshoot_m'] < 1. and result[stage]['backward_speed_mps'] < .25
                for stage in ('first', 'retarget'))
        (logger.run_dir/'acceptance.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
        logger.log('result','Fixed-hold acceptance',data=result);logger.finish('passed' if result['pass'] else 'failed')
        print(json.dumps(result),flush=True)
        return result
    except BaseException as exc:
        logger.finish('failed',str(exc));raise
    finally:pilot.close()


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--library',type=Path,required=True);p.add_argument('--heading',type=float,default=45.)
    p.add_argument('--name',default='hold_capture_probe');a=p.parse_args()
    raise SystemExit(0 if run(a.library,a.heading,a.name)['pass'] else 1)
