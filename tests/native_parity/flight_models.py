"""Where a program that is being compared has its flight models."""
from pathlib import Path

from places import WHOLE

BUILT = 'data/workspace/build/aerodt/windows-release/bin/vehicle_models'


def root_of_models():
    """Every program flies its own models: the old one those it was delivered with, the new one those its sources give.

    Both work in their own folder. One without any built models takes those of the whole program (places.py)."""
    own = Path.cwd()
    return own if any((own/BUILT).glob('aerodt_uam_pilot_*')) else WHOLE
