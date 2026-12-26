"""Versioned calibration parameters, with no runtime state or truth source. Checked in C++: src/sensor_calibration.cpp."""
import json
from pathlib import Path

from foundation.native import load

MODEL = json.loads((Path(__file__).parent/'packages/uam_known_bias/v1/model.json').read_text(encoding='utf-8'))
PROFILES = ('stochastic', MODEL['model_id'])

KNOWN_BIAS = load('sensor_calibration').KnownBias(MODEL)  # the same numbers for the calculations in C++
validate_profile = KNOWN_BIAS.validate_profile
