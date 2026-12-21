"""Recreate speed/height/individual tilt plots from operating-speed probe logs."""
import argparse
import json
from pathlib import Path
import math
import matplotlib
matplotlib.use('Agg')
from matplotlib import pyplot as plt


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('runs',nargs='+',type=Path)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    fig,axes=plt.subplots(3,len(args.runs),figsize=(6*len(args.runs),8),squeeze=False,sharex='col')
    for column,path in enumerate(args.runs):
        meta=json.loads((path/'manifest.json').read_text(encoding='utf-8'))['metadata']
        events=[json.loads(line) for line in (path/'events.jsonl').read_text(encoding='utf-8').splitlines()]
        rows=[event['data'] for event in events if event['event']=='observation']
        time=[row['time_s']-rows[0]['time_s'] for row in rows]
        axes[0,column].plot(time,[r['command_speed_mps'] for r in rows],'--',color='#334155',label='Requested')
        axes[0,column].plot(time,[r['speed_mps'] for r in rows],color='#007c91',label='Actual')
        axes[0,column].set_title(meta['model']['id']+' / 1600 kg')
        axes[0,column].set_ylabel('Horizontal speed (m/s)');axes[0,column].legend()
        axes[1,column].plot(time,[r['height_error_m'] for r in rows],color='#007c91')
        axes[1,column].axhline(0,color='#94a3b8',lw=.7)
        axes[1,column].set_ylabel('Height error (m)')
        for name,label,color in [('Prop_FL_actuator','Front left','#007c91'),('Prop_RL_actuator','Rear left','#b45309')]:
            axes[2,column].plot(time,[math.degrees(r['actuator_observation']['rotors'][name]['tilt_actual_rad']) for r in rows],label=label,color=color)
        axes[2,column].set_ylabel('Actual rotor tilt (deg)');axes[2,column].set_xlabel('Time after cruise request (s)')
        axes[2,column].legend()
        for ax in axes[:,column]:ax.grid(alpha=.2);ax.set_xlim(time[0],time[-1])
    fig.suptitle('Operator cruise demand: 130 kt (66.87772 m/s)',fontsize=15)
    fig.tight_layout();args.output.parent.mkdir(parents=True,exist_ok=True)
    fig.savefig(args.output,dpi=160)
    fig.savefig(args.output.with_suffix('.svg'))


if __name__=='__main__':main()
