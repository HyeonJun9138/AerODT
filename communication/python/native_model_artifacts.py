"""Locate one explicit compiled model artifact; never substitute a variant. Searched in C++: src/native_model_artifacts.cpp."""
from pathlib import Path

from foundation.native import load

_native = load('native_model_artifacts')
_ROOT = Path(__file__).resolve().parents[2]


def artifact_path(kind, variant, root=None):
    return _native.artifact_path(kind, variant, root or _ROOT)


def model_folder(root=None):
    """The one folder with the compiled models. tools/build_native.py fills it."""
    return _native.model_folder(root or _ROOT)
