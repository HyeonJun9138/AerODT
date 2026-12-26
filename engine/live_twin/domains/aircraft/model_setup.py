"""Select definitions supplied by application composition, not runtime state.

This is the Model Setup step: which model the twin runs for a kind of object,
and with which parameters. Chosen in C++ (src/model_setup.cpp); reading the
model library and asking the operator's current choice stay here.
"""
import json
from pathlib import Path

from foundation.native import load

_native = load('model_setup')
DEFAULT_ESTIMATION = _native.DEFAULT_ESTIMATION
select_model = _native.select_model
aircraft_models = _native.aircraft_models
aircraft_model = _native.aircraft_model


def load_definitions():
    path = Path(__file__).resolve().parents[4] / "models/motion_models/catalog.json"
    return json.loads(path.read_text(encoding="utf-8"))


def estimation_policy(policy=None):
    """A complete estimation policy from whatever part of one was given, as a value or a callable."""
    return _native.estimation_policy(policy() if callable(policy) else policy)
