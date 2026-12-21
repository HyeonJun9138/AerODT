"""Evaluate fixed manual-control gates and plot immutable native observations."""
from pathlib import Path
import argparse
import hashlib
import json
import math
import sys
import numpy as np
ROOT=Path(__file__).resolve().parents[2]
CONTRACT=ROOT/'project_support/tests/validation/conventional1600_manual_acceptance.json'


def evaluate(run,plots=True):
    contract=json.loads(CONTRACT.read_text())
    rows=[json.loads(line)['data'] for line in (run/'events.jsonl').open(encoding='utf-8')
          if json.loads(line).get('event')=='observation']
    stages={name:[r for r in rows if r['stage']==name] for name in dict.fromkeys(r['stage'] for r in rows)}
    checks={}; metrics={}
    def response(name,axis,target):
        group=stages[name];s=np.array([r['manual_state'] for r in group]);values=s[:,axis]
        if axis==7:values=np.gradient(np.unwrap(np.radians(values)),s[:,0])*180/math.pi
        over=max(0.,float(np.max((values-target)/target*100)))
        bad=np.flatnonzero(np.abs(values-target)>abs(target)*contract['settling_fraction'])
        start=int(bad[-1]+1) if len(bad) else 0
        settling=float(s[start,0]-s[0,0]+.04) if start<len(s) and s[-1,0]-s[start,0]>=contract['settling_hold_s'] else None
        metrics[name]={'overshoot_percent':over,'settling_s':settling,'final':float(values[-1]),'target':target}
        checks[name]=over<=contract['max_overshoot_percent'] and settling is not None and settling<=contract['max_settling_s']
    checks['model']=all(r['actuators']['mass_kg']==contract['mass_kg'] and len(r['actuators']['rotors'])==4 and len(r['actuators']['tilts'])==4 for r in rows)
    checks['ground_idle']=all(r['manual_state'][12] and abs(r['manual_state'][3])<.01 for r in stages['ground_idle'])
    checks['landed']=all(r['manual_state'][12] and abs(r['manual_state'][3])<.01 for r in stages.get('ground_stop',[])) and 'ground_stop' in stages
    s=np.array([r['manual_state'] for r in rows]);rates=np.diff(s[:,8])/np.diff(s[:,0]);air=s[:,12]==0
    metrics['maximum_pitch_deg']=float(np.max(abs(s[air,8])))
    metrics['maximum_roll_deg']=float(np.max(abs(s[air,9])))
    metrics['maximum_airborne_pitch_rate_deg_s']=float(np.max(abs(rates[air[1:]&air[:-1]])))
    metrics['collective_upper_observed_s']=float(sum(b['manual_state'][0]-a['manual_state'][0] for a,b in zip(rows,rows[1:]) if b['collective']>=1-1e-6))
    metrics['actuator_observation_period_s']=.04
    metrics['per_rotor_command_saturation']='not available in this manual telemetry version; collective duration is not per-rotor saturation'
    checks['attitude']=metrics['maximum_pitch_deg']<=contract['max_airborne_pitch_deg'] and metrics['maximum_roll_deg']<=contract['max_airborne_roll_deg'] and metrics['maximum_airborne_pitch_rate_deg_s']<=contract['max_airborne_pitch_rate_deg_s']
    for name in ['neutral_capture','descent_release']:
        if name not in stages:continue
        a=np.array([r['manual_state'] for r in stages[name]])
        drift=float(np.max(abs(a[:,3]-a[0,3])))
        speed=float(np.max(abs(a[a[:,0]>a[-1,0]-5,6])))
        metrics[name]={'height_drift_m':drift,'settled_vertical_speed_mps':speed}
        checks[name]=drift<=contract['max_neutral_height_drift_m'] and speed<=contract['max_settled_vertical_speed_mps']
    if 'climb_step' in stages:
        response('climb_step',6,-.8);response('descent_step',6,.6)
        for sign in [1,-1]:
            response(f'roll_{sign}',9,sign*.06*180/math.pi)
            response(f'pitch_{sign}',8,sign*(.05+.25*.5**3)*180/math.pi)
            response(f'yaw_{sign}',7,sign*.105*180/math.pi)
        for name in [x for x in stages if x.startswith(('roll_','pitch_','yaw_')) and x.endswith('_release')]:
            a=np.array([r['manual_state'] for r in stages[name]])
            metrics[name]={'final_speed_mps':float(np.linalg.norm(a[-1,4:6]))}
            checks[name]=metrics[name]['final_speed_mps']<=.25
    else:
        initial=-stages['neutral_capture'][-1]['manual_state'][3]
        a=np.array([r['manual_state'] for r in stages['forward_transition']])
        error=float(np.max(abs(-a[:,3]-initial)))
        metrics['forward_transition']={'max_height_error_m':error,'maximum_tilt_deg':float(max(a[:,10]))}
        checks['forward_transition']=error<=contract['max_transition_height_error_m'] and max(a[:,10])>=contract['full_tilt_min_deg']
        a=np.array([r['manual_state'] for r in stages['cruise']]);error=float(np.max(abs(np.linalg.norm(a[:,4:6],axis=1)-55)))
        metrics['cruise']={'max_speed_error_mps':error,'height_range_m':float(np.ptp(a[:,3]))}
        checks['cruise']=error<=contract['max_cruise_speed_error_mps'] and np.ptp(a[:,3])<1
        a=np.array([r['manual_state'] for r in stages['reverse_transition']]);target=stages['turn_release'][-1]['manual_state'][3]
        metrics['reverse_transition']={'max_height_error_m':float(np.max(abs(a[:,3]-target))), 'final_height_error_m':float(abs(a[-1,3]-target)), 'final_speed_mps':float(np.linalg.norm(a[-1,4:6])),'final_tilt_deg':float(a[-1,10])}
        m=metrics['reverse_transition'];checks['reverse_transition']=m['max_height_error_m']<=5 and m['final_height_error_m']<=1 and m['final_speed_mps']<=.25 and m['final_tilt_deg']<1
    checks={name:bool(value) for name,value in checks.items()}
    result={'run':run.name,'contract_sha256':hashlib.sha256(CONTRACT.read_bytes()).hexdigest(),'checks':checks,'metrics':metrics,'pass':all(checks.values())}
    (run/'acceptance.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    if plots:
        import matplotlib
        matplotlib.use('Agg')
        import matplotlib.pyplot as plt
        fig,axes=plt.subplots(4,1,figsize=(12,10),sharex=True,layout='constrained')
        axes[0].plot(s[:,0],-s[:,3],label='Altitude');axes[0].set_ylabel('Height (m)')
        axes[1].plot(s[:,0],s[:,6],label='Down speed');axes[1].plot(s[:,0],np.linalg.norm(s[:,4:6],axis=1),label='Horizontal speed');axes[1].set_ylabel('Speed (m/s)')
        axes[2].plot(s[:,0],s[:,8],label='Pitch');axes[2].plot(s[:,0],s[:,9],label='Roll');axes[2].plot(s[:,0],s[:,10],label='Actual tilt');axes[2].set_ylabel('Angle (deg)')
        axes[3].plot(s[:,0],[r['command']['throttle'] for r in rows],label='Lever');axes[3].plot(s[:,0],[r['collective'] for r in rows],label='Actual collective command');axes[3].set(xlabel='Physics time (s)',ylabel='Normalized input')
        for ax in axes:ax.grid(alpha=.25);ax.legend(loc='upper right')
        fig.savefig(run/'manual_response.png',dpi=160);plt.close(fig)
        fig,axes=plt.subplots(3,1,figsize=(12,8),sharex=True,layout='constrained')
        yaw_rate=np.gradient(np.unwrap(np.radians(s[:,7])),s[:,0])*180/math.pi
        for ax,name,actual,unit in zip(axes,['roll','pitch','yaw'],[s[:,9],s[:,8],yaw_rate],['deg','deg','deg/s']):
            ax.plot(s[:,0],[r['command'][name] for r in rows],color='tab:orange',label=name+' stick')
            ax.set_ylabel('Stick [-1, 1]');ax.set_ylim(-1.1,1.1);ax.grid(alpha=.25)
            response_axis=ax.twinx();response_axis.plot(s[:,0],actual,label=name+' response',color='tab:blue');response_axis.set_ylabel(unit)
            ax.legend(loc='upper left');response_axis.legend(loc='upper right')
        axes[0].set_title('Pilot stick and physical response (pitch requests climb in wing assistance)')
        axes[-1].set_xlabel('Physics time (s)');fig.savefig(run/'manual_sticks.png',dpi=160);plt.close(fig)
        fig,axes=plt.subplots(3,1,figsize=(12,9),sharex=True,layout='constrained')
        for name in rows[0]['actuators']['rotors']:
            axes[0].plot(s[:,0],[r['actuators']['rotors'][name]['thrust_n'] for r in rows],label=name)
        for name in rows[0]['actuators']['tilts']:
            axes[1].plot(s[:,0],[math.degrees(r['actuators']['tilts'][name]['actual_rad']) for r in rows],label=name+' actual')
            axes[1].plot(s[:,0],[90*r['actuators']['tilts'][name]['command'] for r in rows],'--',label=name+' command')
        for name in rows[0]['actuators']['surfaces']:
            axes[2].plot(s[:,0],[math.degrees(r['actuators']['surfaces'][name]['actual_rad']) for r in rows],label=name)
        for ax,title in zip(axes,['Rotor thrust (N)','Commanded and actual tilt (deg)','Actual control surfaces (deg)']):
            ax.set_ylabel(title);ax.grid(alpha=.25);ax.legend(fontsize=7,ncol=2,loc='upper right')
        axes[-1].set_xlabel('Physics time (s)');fig.savefig(run/'manual_actuators.png',dpi=160);plt.close(fig)
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('runs',nargs='+',type=Path);args=parser.parse_args()
    results=[evaluate(run) for run in args.runs];print(json.dumps(results,indent=2));sys.exit(0 if all(r['pass'] for r in results) else 1)
