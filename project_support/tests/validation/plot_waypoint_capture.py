"""Regenerate route/corner and actuator comparisons from Data RunLogger records."""
import argparse
import json
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np


def load(path):
    metadata=json.loads((path/'manifest.json').read_text(encoding='utf-8'))['metadata']
    rows=[json.loads(s) for s in (path/'events.jsonl').read_text(encoding='utf-8').splitlines()]
    rows=[r['data'] for r in rows if r['event']=='observation']
    return metadata,rows,np.asarray([r['state'] for r in rows])


def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('before','quad','front','output'):p.add_argument('--'+name,type=Path,required=True)
    args=p.parse_args();args.output.mkdir(parents=True,exist_ok=True)
    series=[('Before: quad',*load(args.before)),('Fixed: quad',*load(args.quad)),('Fixed: front',*load(args.front))]
    colors=['#b34245','#087ba4','#168369'];fig,axes=plt.subplots(2,2,figsize=(13,9),layout='constrained')
    points=np.asarray(series[-1][1]['waypoints'])
    for ax in axes[0]:
        ax.plot(points[:,1],points[:,0],color='#6b7280',ls='--',lw=1.2,label='Ordered plan')
        ax.set(xlabel='East (m)',ylabel='North (m)');ax.grid(alpha=.18);ax.set_aspect('equal',adjustable='box')
    for (label,metadata,rows,s),color in zip(series,colors):
        for ax in axes[0]:ax.plot(s[:,2],s[:,1],color=color,label=label,lw=1.5)
        axes[1,0].step(s[:,0],s[:,14],where='post',color=color,label=label)
        axes[1,1].plot(s[:,0],s[:,12],color=color,label=label,lw=1.2)
    axes[0,0].set_title('Same mission: native physics track')
    axes[0,1].set(xlim=(1500,2350),ylim=(-650,450),title='Acute corner: waypoint 4')
    for i in (3,4,5):axes[0,1].annotate(str(i),(points[i,1],points[i,0]),xytext=(6,6),textcoords='offset points')
    axes[1,0].set(xlabel='Simulation time (s)',ylabel='Active waypoint index',title='Before: timeout; fixed: 13/13 and touchdown')
    axes[1,1].axhline(66.87772,color='#6b7280',ls='--',label='Operating cruise request: 130 kt')
    axes[1,1].set(xlabel='Simulation time (s)',ylabel='Actual speed (m/s)',title='Turn and approach braking remain physical')
    for ax in axes.flat:ax.grid(alpha=.18)
    axes[0,0].legend(fontsize=9);axes[1,1].legend(fontsize=8)
    fig.savefig(args.output/'waypoint_capture_comparison.png',dpi=150);plt.close(fig)
    metadata,rows,s=load(args.front);t=s[:,0]
    obs=[r.get('actuators') or r['sample']['actuator_observation'] for r in rows]
    fig,axes=plt.subplots(4,1,figsize=(12,11),sharex=True,layout='constrained')
    axes[0].plot(t,-s[:,3],label='Actual altitude');axes[0].step(t,[-points[min(int(i),len(points)-1),2] for i in s[:,14]],where='post',ls='--',label='Current waypoint altitude')
    axes[0].set_ylabel('Altitude (m)');axes[0].legend()
    for key,label in [('Prop_FL_actuator','FL'),('Prop_FR_actuator','FR'),('Prop_RL_actuator','RL'),('Prop_RR_actuator','RR')]:
        axes[1].plot(t,[o['rotors'][key]['thrust_n'] for o in obs],label=label,lw=1)
    axes[1].set_ylabel('Rotor thrust (N)');axes[1].legend(ncol=4)
    tilt_key='Prop_FL_tilt_actuator';tilt=[o['tilts'][tilt_key] for o in obs]
    axes[2].plot(t,[o['command']*90 for o in tilt],ls='--',label='Front commanded')
    axes[2].plot(t,[np.degrees(o['actual_rad']) for o in tilt],label='Front actual')
    axes[2].plot(t,[np.degrees(o['rotors']['Prop_RL_actuator']['tilt_actual_rad']) for o in obs],label='Rear actual')
    axes[2].set_ylabel('Tilt (deg)');axes[2].legend(ncol=3)
    for key in obs[0]['surfaces']:
        axes[3].plot(t,[np.degrees(o['surfaces'][key]['actual_rad']) for o in obs],label=key.replace('_actuator',''),lw=1)
    axes[3].set(xlabel='Simulation time (s)',ylabel='Surface angle (deg)');axes[3].legend(ncol=3)
    for ax in axes:ax.grid(alpha=.18)
    fig.suptitle('KP2A: observed actuators and altitude on the repaired mission')
    fig.savefig(args.output/'front_route_actuators.png',dpi=150);plt.close(fig)
    metrics={}
    for label,meta,rows,s in series:
        cruising=(s[:,14]>=2)&(s[:,14]<=9)
        metrics[label]={'samples':len(s),'elapsed_s':float(s[-1,0]),'last_waypoint':int(s[-1,14]),
          'grounded':bool(s[-1,13]),'done':bool(s[-1,16]),'maximum_speed_mps':float(max(s[:,12])),
          'maximum_tilt_deg':float(max(s[:,10])),'maximum_pitch_deg':float(max(abs(s[:,8]))),
          'maximum_roll_deg':float(max(abs(s[:,9]))),'cruise_height_error_m':float(max(abs(s[cruising,3]-points[2,2])))}
        actual=[r.get('actuators') or r.get('sample',{}).get('actuator_observation') for r in rows]
        if all(actual):
            saturated=[any(abs(v['actual_rad'])>=.999*.524 for v in o.get('surfaces',{}).values()) for o in actual]
            metrics[label]['surface_limit_sample_seconds']=float(np.sum(np.diff(s[:,0],prepend=0)*saturated))
    (args.output/'route_metrics.json').write_text(json.dumps(metrics,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(metrics))


if __name__=='__main__':main()
