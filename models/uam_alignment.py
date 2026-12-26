"""Versioned analytical model definition and bounded operator preferences. Checked in C++: src/uam_alignment.cpp."""
import json
from pathlib import Path

from foundation.native import load

_native = load('uam_alignment')
MODEL = json.loads((Path(__file__).parent/'packages/uam_sensor_alignment/v1/model.json').read_text(encoding='utf-8'))
DEFAULTS = MODEL['defaults']
BOUNDS = _native.BOUNDS

ALIGNMENT = _native.AlignmentModel(MODEL)  # the same numbers for the calculations in C++
validate = ALIGNMENT.validate
