"""Compatibility alias for ``intelligence.prediction.uam.prism_model``."""
from importlib import import_module as _import_module
import sys as _sys
_implementation = _import_module("intelligence.prediction.uam.prism_model")
_sys.modules[__name__] = _implementation
