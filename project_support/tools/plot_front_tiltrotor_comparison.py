"""Same-command low-speed H2/front-tilt comparison from original numeric logs."""
import argparse
import csv
import json
import math
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[2];sys.path.insert(0,str(ROOT))
from project_support.tools.evaluate_vehicle_probe import load_ticks


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--suite',type=Path,required=True)
    p.add_argument('--baseline',type=Path,required=True);p.add_argument('--output',type=Path,required=True);args=p.parse_args()
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    responses={r['scenario']:ROOT/r['run'] for r in json.loads((args.suite/'acceptance.json').read_text())['responses']}
    fig,axes=plt.subplots(2,2,figsize=(12,8),layout='constrained')
    for ax,case,key,title,actual,goal in zip(axes.flat,
        ('altitude','velocity_x','velocity_y','yaw'),('height_m','vn_mps','ve_mps','yaw_deg'),
        ('Altitude (m)','North velocity (m/s)','East velocity (m/s)','Yaw (deg)'),
        (lambda r:-r['position_ned_m'][2],lambda r:r['velocity_ned_mps'][0],lambda r:r['velocity_ned_mps'][1],lambda r:math.degrees(r['rpy_rad'][2])),
        ('goal_height_m','goal_vn_mps','goal_ve_mps','goal_yaw_deg')):
        baseline=list(csv.DictReader((args.baseline/f'final_h2_{case}.csv').open()))[::5]
        front=load_ticks(responses[case])[::5]
        ax.plot([float(r['t_s'])-40 for r in baseline],[float(r[key]) for r in baseline],label='H2 four-tilt')
        ax.plot([r['t_s']-40 for r in front],[actual(r) for r in front],label='Front two-tilt')
        ax.plot([r['t_s']-40 for r in front],[r[goal] for r in front],'--',color='black',alpha=.5,label='Command')
        ax.set_xlim(-2,30);ax.set_title(title);ax.set_xlabel('Time from command (s)');ax.grid(alpha=.25);ax.legend(fontsize=8)
        ax.ticklabel_format(axis='y',useOffset=False,style='plain')
    fig.suptitle('Same 1,600 kg H2 plant parameters | same hover step conditions')
    args.output.parent.mkdir(parents=True,exist_ok=True);fig.savefig(args.output,dpi=160);plt.close(fig)


if __name__=='__main__':main()
