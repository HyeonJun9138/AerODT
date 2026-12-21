"""Compatibility entry point for ``intelligence.prediction.uam.prism_worker``."""
import runpy as _runpy

if __name__ == "__main__":
    _runpy.run_module("intelligence.prediction.uam.prism_worker", run_name="__main__")
else:
    from importlib import import_module as _import_module
    import sys as _sys
    _implementation = _import_module("intelligence.prediction.uam.prism_worker")
    _sys.modules[__name__] = _implementation
