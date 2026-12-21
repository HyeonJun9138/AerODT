"""49-point equilibrium table and plot, regenerated from the native Data log."""
import argparse
import csv
import json
from pathlib import Path


def render(run):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib.colors import ListedColormap
    rows=[json.loads(e['message']) for e in map(json.loads,(run/'events.jsonl').read_text().splitlines()) if e['event']=='sample']
    if len(rows)!=49:raise ValueError('Expected the declared 7 x 7 scan')
    speeds=sorted({r['speed_mps'] for r in rows});angles=sorted({r['tilt_deg'] for r in rows})
    flat=[]
    for r in rows:
        rotor=[u for k,u in r['actuators'].items() if k.startswith('Prop_') and 'tilt' not in k]
        bound=[k for k,u in r['actuators'].items() if 'tilt' not in k and (abs(u-1)<1e-6 or abs(u+1)<1e-6 or k.startswith('Prop_') and abs(u-.02)<1e-6)]
        cause=('static equilibrium found; dynamic/stall margin not certified' if r['feasible'] else
               'force deficit with rotor upper saturation' if r['moment_residual_nm']<=5 else
               'coupled force and pitch deficit within declared attitude/actuator limits')
        flat.append({**{k:v for k,v in r.items() if k!='actuators'},'min_rotor_command':min(rotor),
            'max_rotor_command':max(rotor),'active_bounds':';'.join(bound),'interpretation':cause})
    with (run/'envelope.csv').open('w',newline='',encoding='utf-8') as f:
        writer=csv.DictWriter(f,fieldnames=list(flat[0]));writer.writeheader();writer.writerows(flat)
    matrix=[[next(r for r in rows if r['speed_mps']==v and r['tilt_deg']==a) for a in angles] for v in speeds]
    fig,ax=plt.subplots(figsize=(10,7),layout='constrained')
    ax.imshow([[int(r['feasible']) for r in row] for row in matrix],cmap=ListedColormap(['#f9ddd8','#d7eee6']),vmin=0,vmax=1)
    for i,row in enumerate(matrix):
        for j,r in enumerate(row):
            text=f"YES\npitch {r['pitch_deg']:.1f} deg" if r['feasible'] else f"NO\nF {r['force_residual_n']:.0f} N\nMy {r['pitch_residual_nm']:.0f} Nm"
            ax.text(j,i,text,ha='center',va='center',fontsize=8,color='#173b46' if r['feasible'] else '#802e25')
    ax.set_xticks(range(len(angles)),angles);ax.set_yticks(range(len(speeds)),speeds)
    ax.set_xlabel('Front rotor actual tilt (deg)');ax.set_ylabel('Airspeed (m/s)')
    ax.set_title(f"Front tiltrotor | static equilibrium: {sum(r['feasible'] for r in rows)} / {len(rows)} points\nPitch search +/-20 deg, roll/yaw 0; residual limits 5 N and 5 Nm")
    fig.savefig(run/'envelope.png',dpi=160);plt.close(fig)
    summary={'points':len(rows),'feasible':sum(r['feasible'] for r in rows),
        'meaning':'Static model equilibrium within searched attitudes. Does not certify dynamic path, stall margin, gusts or failures.',
        'failed':[r for r in flat if not r['feasible']]}
    (run/'envelope.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps({'run':str(run),'points':summary['points'],'feasible':summary['feasible']}))


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('run',type=Path);render(p.parse_args().run)
