"""Regenerate a before/after fixed-hold comparison from retained native logs."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger


def read_run(path):
    metadata = json.loads((path / 'manifest.json').read_text(encoding='utf-8'))['metadata']
    heading = math.radians(metadata['heading_deg'])
    direction = (math.cos(heading), math.sin(heading))
    rows = []
    for line in (path / 'events.jsonl').read_text(encoding='utf-8').splitlines():
        event = json.loads(line)
        if event['event'] != 'observation':
            continue
        data = event['data']
        target = data.get('hold_target')
        if target is None:
            continue
        state = data['state']
        rows.append((data['hold_elapsed_s'],
                     sum((state[i + 1] - target[i]) * direction[i] for i in range(2)),
                     sum(state[i + 4] * direction[i] for i in range(2)),
                     target[2] - state[3]))
    if not rows:
        raise ValueError(f'No hold observations in {path}')
    acceptance = json.loads((path / 'acceptance.json').read_text(encoding='utf-8'))
    return rows, acceptance, metadata


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--before', type=Path, required=True)
    parser.add_argument('--after', type=Path, required=True)
    parser.add_argument('--label', required=True)
    args = parser.parse_args()
    before, old_result, old_metadata = read_run(args.before)
    after, new_result, new_metadata = read_run(args.after)
    for key in ('heading_deg', 'waypoints', 'policy', 'observation_step_s'):
        if old_metadata[key] != new_metadata[key]:
            raise ValueError(f'Comparison settings differ: {key}')
    sources = [args.before.resolve(), args.after.resolve()]
    logger = RunLogger(ROOT / 'data/workspace', 'fixed_hold_comparison', {
        'label': args.label,
        'sources': [str(path) for path in sources],
        'events_sha256': [hashlib.sha256((path / 'events.jsonl').read_bytes()).hexdigest()
                          for path in sources],
        'acceptance': 'Capture within 60 s; horizontal error <= 1 m and speed <= 0.25 m/s, retained through the stage.'})
    try:
        plt.rcParams.update({'font.family': 'Malgun Gothic', 'axes.unicode_minus': False,
                             'font.size': 11, 'axes.spines.top': False,
                             'axes.spines.right': False})
        fig, axes = plt.subplots(3, 1, figsize=(12, 8.2), sharex=True)
        for rows, label, color in ((before, '보정 전', '#aa4b40'),
                                   (after, '속도 감쇠 적용', '#166899')):
            for i, axis in enumerate(axes):
                axis.plot([r[0] for r in rows], [r[i + 1] for r in rows],
                          label=label, color=color, linewidth=1.8)
        for axis in axes:
            axis.axhline(0, color='#626d76', linewidth=.7)
            axis.axvline(180, color='#606770', linestyle='--', linewidth=1)
            axis.axvspan(0, 60, color='#9099a3', alpha=.06)
            axis.grid(alpha=.16)
            axis.set_xlim(0, 300)
        axes[0].set_ylabel('진행축 위치 오차 (m)')
        axes[1].set_ylabel('진행축 속도 (m/s)')
        axes[2].set_ylabel('고도 오차 (m)')
        axes[2].ticklabel_format(axis='y', style='plain', useOffset=False)
        axes[2].set_xlabel('최초 체공 명령 이후 시간 (s)')
        axes[0].legend(loc='upper right', frameon=False)
        axes[0].annotate('180 s: 대기점 30 m 이동', (180, 0), (187, 48),
                         arrowprops={'arrowstyle': '->', 'color': '#606770'}, fontsize=10)
        old_first, new_first = old_result['first'], new_result['first']
        old_second, new_second = old_result['retarget'], new_result['retarget']
        fig.suptitle(f'{args.label} · 고정 대기점 체공 안정화', fontsize=18, y=.98)
        fig.text(.5, .925,
                 f"최초 정착 {old_first['settling_s']:.1f} → {new_first['settling_s']:.1f} s"
                 f"   |   목표 이동 후 정착 {old_second['settling_s']:.1f} → {new_second['settling_s']:.1f} s",
                 ha='center', fontsize=12)
        fig.text(.08, .034, '동일 8 m/s 진입 · 실제 물리 적분 · 1 m / 0.25 m/s 정착 기준 · 대기 해제 후 임무 복귀 및 착륙', fontsize=10)
        fig.text(.08, .012, '최초 명령 직후의 제동 거리는 유지됩니다. 회색 구간은 최초 정착 판정 시간 60초입니다.', fontsize=10, color='#505961')
        fig.subplots_adjust(top=.88, bottom=.12, left=.11, right=.97, hspace=.2)
        for extension in ('png', 'svg'):
            fig.savefig(logger.run_dir / f'hold_comparison.{extension}', dpi=170, facecolor='white')
        plt.close(fig)
        result = {'before': old_result, 'after': new_result,
                  'baseline_meets_60s': all(old_result[stage]['settling_s'] is not None
                                           and old_result[stage]['settling_s'] <= 60
                                           for stage in ('first', 'retarget'))}
        (logger.run_dir / 'comparison.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
        logger.finish('completed')
        print('HOLD_COMPARISON_RUN=' + str(logger.run_dir))
    except BaseException as exc:
        logger.finish('failed', str(exc))
        raise


if __name__ == '__main__':
    main()
