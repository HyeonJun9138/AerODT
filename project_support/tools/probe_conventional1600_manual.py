"""Replay pilot lever/stick commands against the real manual DLL; retain failures."""
from pathlib import Path
import argparse
import hashlib
import json
import math
import sys
ROOT=Path(__file__).resolve().parents[2];sys.path.insert(0,str(ROOT))
from communication.python.manual_runtime import ManualRuntime
from data.python.aerodt.data.run_logger import RunLogger


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--library',type=Path,required=True)
    parser.add_argument('--scenario',choices=['hover','flight'],default='hover')
    args=parser.parse_args()
    runtime=ManualRuntime(path=args.library)
    logger=RunLogger(ROOT/'data/workspace','conventional1600_manual',{
        'scenario':args.scenario,'library_sha256':hashlib.sha256(args.library.read_bytes()).hexdigest(),
        'physics_step_s':.004,'observation_step_s':.04,'control':'manual H2 attitude/transition assistance'})
    print('MANUAL_RUN='+str(logger.run_dir),flush=True)
    rows=[];stage_results=[]

    def fly(name,seconds,throttle=.1,roll=0,pitch=0,yaw=0,wing=False,stop=None):
        start=rows[-1]['state'][0] if rows else 0.
        group=[]
        command=dict(throttle=throttle,roll=roll,pitch=pitch,yaw=yaw,wing=wing)
        for _ in range(math.ceil(seconds/.04)):
            state=runtime.step(**command,steps=10)
            observation=runtime.actuator_observation()
            # Same layout as automatic read-only replay; original 13 values also saved.
            view=state[:12]+[math.hypot(*state[4:7]),state[12],0,0,state[12]]
            row={'stage':name,'command':command,'manual_state':state,'state':view,
                 'collective':runtime.collective(),'actuators':observation}
            logger.log('observation','manual physical observation',data=row)
            rows.append(row);group.append(row)
            if not all(math.isfinite(v) for v in state) or abs(state[8])>45 or abs(state[9])>45:
                raise RuntimeError('Manual aircraft left 45 degree research attitude envelope')
            if observation['mass_kg']!=1600 or len(observation['tilts'])!=4:
                raise RuntimeError('Wrong manual model loaded')
            if stop and stop(state):break
        end=group[-1]['manual_state']
        stats={'stage':name,'start_s':start,'end_s':end[0], 'command':command,
               'height_m':-end[3],'speed_mps':math.hypot(*end[4:6]),'down_speed_mps':end[6],
               'pitch_deg':end[8],'roll_deg':end[9],'yaw_deg':end[7],'tilt_deg':end[10],
               'grounded':bool(end[12]),'collective':runtime.collective(),
               'max_abs_pitch_deg':max(abs(r['state'][8]) for r in group),
               'max_abs_roll_deg':max(abs(r['state'][9]) for r in group),
               'height_range_m':[min(-r['state'][3] for r in group),max(-r['state'][3] for r in group)],
               'max_pitch_rate_deg_s':max([0]+[abs((b['state'][8]-a['state'][8])/(b['state'][0]-a['state'][0])) for a,b in zip(group,group[1:])])}
        stage_results.append(stats);print(json.dumps(stats),flush=True)
        return stats

    try:
        fly('ground_idle',3,throttle=.1)
        if args.scenario=='hover':
            fly('takeoff',50,throttle=.13)
            fly('neutral_capture',20)
            fly('climb_step',15,throttle=.13)
            fly('climb_release',20)
            fly('descent_step',15,throttle=.07)
            fly('descent_release',20)
            for axis in ['roll','pitch','yaw']:
                for sign in [1,-1]:
                    fly(f'{axis}_{sign}',15,**{axis:sign*.5})
                    fly(f'{axis}_{sign}_release',20)
            fly('landing',240,throttle=.07,stop=lambda s:bool(s[12]))
        else:
            fly('takeoff',220,throttle=.13,stop=lambda s:-s[3]>=150)
            fly('neutral_capture',20)
            fly('forward_transition',100,throttle=1,wing=True)
            fly('cruise',30,throttle=1,wing=True)
            fly('climb',10,throttle=1,pitch=.5,wing=True)
            fly('climb_release',30,throttle=1,wing=True)
            fly('turn_right',15,throttle=1,roll=.4,yaw=.2,wing=True)
            fly('turn_release',30,throttle=1,wing=True)
            fly('reverse_transition',100,throttle=.1)
            fly('landing',600,throttle=.07,stop=lambda s:bool(s[12]))
        fly('ground_stop',5,throttle=0)
        result={'completed':True,'scenario':args.scenario,'stages':stage_results,
                'landed':bool(rows[-1]['manual_state'][12]),
                'limits_note':'completion only; independently assess raw observations for response acceptance'}
        (logger.run_dir/'completion.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
        logger.finish('completed');return 0
    except BaseException as error:
        logger.finish('failed',str(error));raise
    finally:runtime.close()


if __name__=='__main__':raise SystemExit(main())
