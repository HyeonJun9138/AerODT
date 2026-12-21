"""Compare actual native route/actuator observations; regenerate from raw logs."""
import argparse
import json
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np


def load(folder):
    meta=json.loads((folder/'manifest.json').read_text(encoding='utf-8'))['metadata']
    rows=[]
    for line in (folder/'events.jsonl').read_text(encoding='utf-8').splitlines():
        record=json.loads(line)
        if record['event']=='observation':rows.append(record['data'])
    return meta,rows,np.asarray([r['state'] for r in rows])


def metrics(meta,rows,s):
    w=np.asarray(meta['waypoints']);indices=s[:,14].astype(int)
    intervals=np.diff(s[:,0],prepend=0.)
    last_wing=int(np.flatnonzero(w[:,4])[-1])
    cruise=(indices>=2)&(indices<last_wing)
    high=False;reversals=0;cruise_reentries=0;deviation=[];altitude=[]
    for row in s[cruise]:
        if row[10]>75 and not high:
            if reversals:cruise_reentries+=1
            high=True
        if high and row[10]<15:reversals+=1;high=False
        i=int(row[14]);dist=[]
        for j in (i-1,i,i+1):
            if not 1<=j<len(w) or not w[j,4]:continue
            a=w[j-1,:2];d=w[j,:2]-a
            f=np.clip(np.dot(row[1:3]-a,d)/max(1e-12,np.dot(d,d)),0,1)
            dist.append(np.linalg.norm(row[1:3]-a-f*d))
        deviation.append(min(dist))
        # Exclude the start of cruise while still serving the preceding climb.
        if abs(w[i,2]-w[i-1,2])<1:altitude.append(abs(row[3]-w[i,2]))
    actuators=[r.get('actuators') or r['sample']['actuator_observation'] for r in rows]
    saturated=sum(dt for dt,a in zip(intervals,actuators)
        if any(abs(v['actual_rad'])>=.5235 for v in a['surfaces'].values()))
    start=np.flatnonzero(s[:,10]>1)
    return dict(elapsed_s=float(s[-1,0]),landed=bool(s[-1,16] and s[-1,13]),
        acquired_indices=sorted(set(indices.tolist())),maximum_tilt_deg=float(s[:,10].max()),
        cruise_full_reversals=reversals,cruise_reentries_after_reversal=cruise_reentries,
        cruise_tilt_below_15_s=float(intervals[cruise&(s[:,10]<15)].sum()),
        cruise_tilt_downward_travel_deg=float(np.maximum(0,-np.diff(s[cruise,10])).sum()),
        cruise_adjacent_segment_deviation_max_m=max(deviation,default=0),
        cruise_level_target_altitude_error_max_m=max(altitude,default=0),
        maximum_pitch_deg=float(abs(s[:,8]).max()),maximum_roll_deg=float(abs(s[:,9]).max()),
        maximum_speed_mps=float(s[:,12].max()),surface_limit_sample_time_s=saturated,
        transition_start=dict(time_s=float(s[start[0],0]),waypoint=int(indices[start[0]]),
            height_m=float(-s[start[0],3])) if len(start) else None)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--before',type=Path,required=True);p.add_argument('--after',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True);p.add_argument('--stem',default='transition')
    a=p.parse_args();a.output.mkdir(parents=True,exist_ok=True)
    series=[('Before','#aa5353',load(a.before)),('Refined','#087f88',load(a.after))]
    w=np.asarray(series[-1][2][0]['waypoints'])
    fig,ax=plt.subplots(3,2,figsize=(14,12),layout='constrained')
    ax[0,0].plot(w[:,1],w[:,0],'--',color='#626970',lw=1,label='Ordered route')
    for i,v in enumerate(w):ax[0,0].annotate(str(i),(v[1],v[0]),fontsize=7)
    result={}
    for label,color,(meta,rows,s) in series:
        t=s[:,0]
        ax[0,0].plot(s[:,2],s[:,1],color=color,lw=1.2,label=label)
        ax[0,1].plot(t,s[:,14],color=color,label=label)
        ax[1,0].plot(t,s[:,10],color=color,label=label)
        ax[1,1].plot(t,s[:,12],color=color,label=label)
        ax[2,0].plot(t,-s[:,3],color=color,label=label)
        ax[2,1].plot(t,s[:,9],color=color,label=label)
        result[label]=metrics(meta,rows,s)
    ax[0,0].set(xlabel='East (m)',ylabel='North (m)',title='Physical track and ordered waypoints');ax[0,0].set_aspect('equal',adjustable='box')
    ax[0,1].set(ylabel='Active waypoint',title='Observed route progress')
    ax[1,0].set(ylabel='Actual front tilt (deg)',title='Actual actuator angle')
    ax[1,1].axhline(66.87772,ls='--',color='#888',label='130 kt cruise request')
    ax[1,1].set(ylabel='Horizontal speed (m/s)',title='Cruise request unchanged; physical turn/approach braking')
    ax[2,0].set(ylabel='Relative altitude (m)',title='Observed altitude')
    ax[2,1].set(ylabel='Roll (deg)',title='Observed bank through bends')
    for axes in ax.flat:axes.grid(alpha=.2);axes.legend(fontsize=8)
    for axes in [ax[0,1],*ax[1],*ax[2]]:axes.set_xlabel('Simulation time (s)')
    fig.savefig(a.output/(a.stem+'_comparison.png'),dpi=145);plt.close(fig)
    meta,rows,s=series[-1][2]
    observed=[r.get('actuators') or r['sample']['actuator_observation'] for r in rows]
    fig,ax=plt.subplots(3,1,figsize=(13,10),sharex=True,layout='constrained')
    for rotor in observed[0]['rotors']:
        ax[0].plot(s[:,0],[o['rotors'][rotor]['thrust_n'] for o in observed],label=rotor.replace('_actuator',''))
    for name in observed[0]['tilts']:
        ax[1].plot(s[:,0],[np.degrees(o['tilts'][name]['actual_rad']) for o in observed],label=name+' actual')
        ax[1].plot(s[:,0],[90*o['tilts'][name]['command'] for o in observed],'--',label=name+' command')
    for rotor in ('Prop_RL_actuator','Prop_RR_actuator'):
        ax[1].plot(s[:,0],[np.degrees(o['rotors'][rotor]['tilt_actual_rad']) for o in observed],label=rotor+' actual')
    for name in observed[0]['surfaces']:
        ax[2].plot(s[:,0],[np.degrees(o['surfaces'][name]['actual_rad']) for o in observed],label=name)
    for axis,title in zip(ax,('Individual rotor thrust (N)','Commanded and actual tilt (deg)','Actual surface deflection (deg)')):
        axis.set_ylabel(title);axis.grid(alpha=.2);axis.legend(fontsize=8,ncol=2)
    ax[-1].set_xlabel('Simulation time (s)')
    fig.suptitle('KP2A 1600 kg | native actuator observations | '+a.after.name)
    fig.savefig(a.output/(a.stem+'_actuators.png'),dpi=145);plt.close(fig)
    (a.output/(a.stem+'_metrics.json')).write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps(result,indent=2))


if __name__=='__main__':main()
