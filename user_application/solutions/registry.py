"""Compatibility import for existing solution registry consumers."""
import sys
from solutions import registry as _registry

sys.modules[__name__] = _registry
