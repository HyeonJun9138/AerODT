"""Computes the heaps of cumulus the painted sky and the low clouds are made of.

Nothing is drawn: warm, moist air rises over a warm ground in a large-eddy simulation (cloud_fields/air.py), and four
moments of two runs are kept as volumes of 256 x 256 x 32 cells (cloud_fields/skin.py). No outside material is used.

    python tools/visual_assets/build_cloud_fields.py <folder for the runs>

Needs torch with a CUDA card (about 9 GB; some 25 minutes a run on an RTX 4090) and scipy. Runs that are there already are
used again. Writes models/visual_assets/environment/sky/*.bin, read by visualization/web/cloud_field.js.
"""
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / 'models' / 'visual_assets' / 'environment' / 'sky'
# Name of the file: the run and the minute it is taken from. An hour apart nothing is left of the first heaps.
FIELDS = {'fair_a': ('fair', 60), 'fair_b': ('fair', 120), 'broken_a': ('broken', 80), 'broken_b': ('broken', 60)}


def main(runs: Path) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for case in sorted({case for case, _ in FIELDS.values()}):
        if not (runs / case / 'last.npz').exists():
            subprocess.run([sys.executable, HERE / 'cloud_fields' / 'air.py', case, runs / case], check=True)
    for name, (case, minute) in FIELDS.items():
        subprocess.run([sys.executable, HERE / 'cloud_fields' / 'skin.py', runs / case / f't{minute:03d}.npz', OUT / f'{name}.bin'], check=True)


if __name__ == '__main__':
    main(Path(sys.argv[1]))
