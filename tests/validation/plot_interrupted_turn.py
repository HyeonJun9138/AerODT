"""Regenerate the interrupted-turn comparison from preserved native logs."""
import argparse
import json
from pathlib import Path
import sys

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger


def states(path):
    return np.asarray([row['data']['state'] for line in (path / 'events.jsonl').open(encoding='utf-8')
                       if (row := json.loads(line))['event'] == 'observation'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--before', type=Path, required=True)
    parser.add_argument('--after', type=Path, required=True)
    parser.add_argument('--uninterrupted-before', type=Path, required=True)
    parser.add_argument('--uninterrupted-after', type=Path, required=True)
    args = parser.parse_args()
    before, after = states(args.before), states(args.after)
    metadata = json.loads((args.after / 'manifest.json').read_text(encoding='utf-8'))['metadata']
    plan = np.array(metadata['waypoints'])
    logger = RunLogger(ROOT / 'data/workspace', 'interrupted_turn_comparison',
                       {key: str(value) for key, value in vars(args).items()})
    try:
        figure, axes = plt.subplots(1, 3, figsize=(15, 5), constrained_layout=True)
        for ax in axes[:2]:
            ax.plot(plan[:, 1] / 1000, plan[:, 0] / 1000, 'o--', color='#777777', ms=3, label='Ordered plan')
            ax.set(xlabel='East (km)', ylabel='North (km)')
            ax.grid(alpha=.2)
            ax.set_aspect('equal', adjustable='datalim')
        axes[0].plot(before[:, 2] / 1000, before[:, 1] / 1000, color='#b34e3d', label='Before')
        axes[0].set_title('Before: missed waypoint remains active')
        axes[1].plot(after[:, 2] / 1000, after[:, 1] / 1000, color='#007a8a', label='After')
        axes[1].plot(plan[9, 1] / 1000, plan[9, 0] / 1000, 'x', ms=10, color='#b34e3d', label='Missed WP 10')
        axes[1].annotate('Existing approach excursion\nremains ~1.56 km', xy=(10.75, 9.81),
                         xytext=(2, 9), arrowprops={'arrowstyle':'->'}, fontsize=9)
        axes[1].set_title('After: recovery and landing')
        for name, values, color in [('Before', before, '#b34e3d'), ('After', after, '#007a8a')]:
            axes[2].step(values[:, 0], values[:, 14] + 1, where='post', color=color, label=name)
        axes[2].axvspan(metadata['hold_start_s'], metadata['hold_release_s'], color='#b6bac5', alpha=.5, label='Clearance hold')
        axes[2].set(xlabel='Physical time (s)', ylabel='Active waypoint (15 = complete)',
                    title='Acquisition order is preserved')
        axes[2].grid(alpha=.2)
        for ax in axes:
            ax.legend(fontsize=8)
        figure.suptitle('KP2A 1600 kg | VP024 F1 → VP034 F3 | reconstructed clearance interruption')
        figure.savefig(logger.run_dir / 'interrupted_turn.png', dpi=170)
        plt.close(figure)
        identical = np.array_equal(states(args.uninterrupted_before), states(args.uninterrupted_after))
        result = {'uninterrupted_observations_identical': identical,
                  'before': json.loads((args.before / 'acceptance.json').read_text()),
                  'after': json.loads((args.after / 'acceptance.json').read_text()),
                  'scope': 'Recovery completion only. Approach excursion is unresolved; not a corridor-quality pass.'}
        (logger.run_dir / 'comparison.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
        logger.finish('compared')
        print('COMPARISON_RUN=' + str(logger.run_dir))
        print('Uninterrupted states identical:', identical)
    except BaseException as exc:
        logger.finish('failed', str(exc))
        raise


if __name__ == '__main__':
    main()
