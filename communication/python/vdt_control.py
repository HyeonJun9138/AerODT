"""SimpleFlight's attitude law and bounded allocation for the VDT aircraft.

The calculations are C++: engine/simulation/control/simple_flight/bindings/vdt_control.cpp over the headers SimpleFlight itself uses.
"""

from functools import lru_cache
import os

from foundation.native import load

_native = load('vdt_control')


@lru_cache(maxsize=1)
def _library():
    """The calculations, a part of the program. A library of its own that somebody still asks for would not be the one that
    flies, so it is refused."""
    requested = os.environ.get("AERODT_VDT_CONTROL_LIBRARY")
    if requested:
        raise OSError(f"SimpleFlight 계산은 프로그램에 들어 있어 다른 라이브러리로 바꿀 수 없습니다: {requested}")
    return _native


class VdtSimpleFlight(_native.VdtSimpleFlight):
    def __init__(self, inertia):
        _library()
        super().__init__(inertia)
