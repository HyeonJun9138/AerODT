"""Assess sampled physical mission stability and regenerate comparison plots."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import numpy as np


def load(run):
    return [r['data'] for line in (Path(run)/'events.jsonl').read_text(encoding='utf-8').splitlines()
            if (r := json.loads(line))['event'] == 'observation']


def assess(run):
    rows = load(run)
    s = np.array([r['state'] for r in rows]); dt = np.diff(s[:,0])
    rates = np.diff(np.unwrap(np.deg2rad(s[:,[8,9]]), axis=0), axis=0)/dt[:,None]*180/np.pi
    cruise = (s[:,10]>89) & (np.abs(s[:,6])<.25)
    report = {'run':str(run), 'sample_period_s':float(np.median(dt)),
              'pitch_range_deg':[float(s[:,8].min()),float(s[:,8].max())],
              'max_abs_pitch_deg':float(np.abs(s[:,8]).max()),
              'max_abs_roll_deg':float(np.abs(s[:,9]).max()),
              'max_pitch_rate_deg_s':float(np.abs(rates[:,0]).max()),
              'rms_pitch_rate_deg_s':float(np.sqrt(np.mean(rates[:,0]**2))),
              'max_roll_rate_deg_s':float(np.abs(rates[:,1]).max()),
              'full_tilt_duration_s':float(np.sum(dt[s[:-1,10]>89])),
              'cruise_pitch_std_deg':float(np.std(s[cruise,8])) if np.any(cruise) else None,
              'elapsed_s':float(s[-1,0]), 'landed':bool(s[-1,13] and s[-1,16])}
    # Additional research mission stability gates fixed before final tuning.
    # Existing response/transition limits are checked separately, unchanged.
    report['limits']={'max_pitch_rate_deg_s':10., 'max_roll_rate_deg_s':12.,
                      'max_abs_pitch_deg':22., 'max_abs_roll_deg':30.}
    metadata=json.loads((Path(run)/'manifest.json').read_text(encoding='utf-8'))['metadata']
    if metadata.get('from_port'):
        points=np.array([[0,0,0],*[w[:3] for w in metadata['waypoints']]])
        errors=[]
        for state in s:
            i=min(int(state[14]),len(points)-2)
            start,end=points[i,:2],points[i+1,:2]
            leg=end-start;offset=state[1:3]-start
            fraction=np.clip(offset@leg/max(leg@leg,1e-20),0,1)
            errors.append(float(np.linalg.norm(offset-fraction*leg)))
        report['max_active_leg_distance_m']=max(errors)
        report['rms_active_leg_distance_m']=float(np.sqrt(np.mean(np.square(errors))))
        report['limits']['max_active_leg_distance_m']=150.
        report['touchdown_horizontal_error_m']=float(np.linalg.norm(s[-1,1:3]-points[-1,:2]))
        report['limits']['touchdown_horizontal_error_m']=.3
    report['pass']=report['landed'] and all(report[k]<=v for k,v in report['limits'].items())
    (Path(run)/'stability.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    return report


def plot_route(run):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    run=Path(run);s=np.array([r['state'] for r in load(run)])
    data=json.loads((run/'manifest.json').read_text(encoding='utf-8'))['metadata']
    w=np.array([[0,0,0],*[x[:3] for x in data['waypoints']]])
    fig,axes=plt.subplots(2,2,figsize=(13,9),layout='constrained')
    axes[0,0].plot(w[:,1]/1000,w[:,0]/1000,'--',color='gray',label='Saved planned route')
    axes[0,0].plot(s[:,2]/1000,s[:,1]/1000,label='Physical trajectory',lw=1.5)
    axes[0,0].set(xlabel='East (km)',ylabel='North (km)',title=f"{data['from_port']} → {data['to_port']}")
    axes[0,0].axis('equal');axes[0,0].legend()
    target=-w[np.minimum(s[:,14].astype(int)+1,len(w)-1),2]
    axes[0,1].plot(s[:,0],target,'--',color='gray',label='Current waypoint altitude')
    axes[0,1].plot(s[:,0],-s[:,3],label='Actual altitude');axes[0,1].set(ylabel='Altitude above departure (m)');axes[0,1].legend()
    axes[1,0].plot(s[:,0],s[:,8],label='Pitch');axes[1,0].plot(s[:,0],s[:,9],label='Roll');axes[1,0].set(ylabel='Attitude (deg)',xlabel='Physics time (s)');axes[1,0].legend()
    axes[1,1].plot(s[:,0],s[:,10],label='Actual front tilt (deg)');axes[1,1].plot(s[:,0],s[:,12],label='Speed (m/s)');axes[1,1].set(xlabel='Physics time (s)');axes[1,1].legend()
    for ax in axes.flat:ax.grid(alpha=.25);ax.ticklabel_format(useOffset=False,style='plain')
    fig.savefig(run/'route_response.png',dpi=160);plt.close(fig)


def plot(runs, output):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    fig, axes=plt.subplots(4,1,figsize=(12,10),sharex=True,layout='constrained')
    for run in runs:
        s=np.array([r['state'] for r in load(run)])
        label=Path(run).name
        for ax,y in zip(axes,[s[:,8],s[:,9],s[:,10],s[:,12]]):ax.plot(s[:,0],y,label=label,lw=1)
    for ax,label in zip(axes,['Pitch (deg)','Roll (deg)','Actual front tilt (deg)','Speed (m/s)']):
        ax.set_ylabel(label);ax.grid(alpha=.25);ax.ticklabel_format(useOffset=False,style='plain')
    axes[0].legend(fontsize=8);axes[-1].set_xlabel('Physics time (s)')
    fig.savefig(output,dpi=160);plt.close(fig)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('runs',nargs='+',type=Path);p.add_argument('--plot',type=Path)
    a=p.parse_args();reports=[assess(run) for run in a.runs]
    for run in a.runs:
        if (run/'route.json').exists():plot_route(run)
    if a.plot:plot(a.runs,a.plot)
    print(json.dumps(reports,indent=2))
