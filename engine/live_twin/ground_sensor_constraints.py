"""Compatibility import for the uam live-twin implementation.

New code imports ``engine.live_twin.domains.uam.ground_sensor_constraints`` directly.  This alias preserves the historical
module object as well as its monkey-patching behaviour during migration.
"""
from importlib import import_module as _import_module
import sys as _sys

_implementation = _import_module("engine.live_twin.domains.uam.ground_sensor_constraints")
_sys.modules[__name__] = _implementation
