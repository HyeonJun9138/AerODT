"""C ABI for the same attitude law and bounded wrench solver used by SimpleFlight."""

import ctypes
from functools import lru_cache, partial
import os
from pathlib import Path
import sys
from types import SimpleNamespace


class _PitchRotor(ctypes.Structure):
    _fields_ = [
        ("rows", ctypes.c_size_t), ("columns", ctypes.c_size_t),
        *((name, ctypes.POINTER(ctypes.c_double)) for name in ("advance", "pitch", "ct", "cp")),
        *((name, ctypes.c_double) for name in ("diameter", "diameter4", "diameter5", "gear", "efficiency",
                                              "rpm_limit", "kv", "kt", "resistance", "friction", "current_limit")),
    ]


@lru_cache(maxsize=1)
def _library():
    root = Path(__file__).resolve().parents[2] / "project_support/build"
    preset = "windows-release" if os.name == "nt" else "linux-release"
    name = (
        "aerodt_vdt_control.dll"
        if os.name == "nt"
        else "libaerodt_vdt_control.dylib" if sys.platform == "darwin" else "libaerodt_vdt_control.so"
    )
    candidates = [root / "aerodt" / preset / "bin" / name, root / "vdt_kp2/bin" / name]
    explicit = os.environ.get("AERODT_VDT_CONTROL_LIBRARY")
    path = Path(explicit).resolve() if explicit else next((p for p in candidates if p.is_file()), candidates[0])
    lib = ctypes.CDLL(str(path))
    doubles = ctypes.POINTER(ctypes.c_double)
    lib.aerodt_vdt_attitude.argtypes = [doubles] * 6
    lib.aerodt_vdt_attitude.restype = None
    lib.aerodt_vdt_allocate.argtypes = [doubles] * 3
    lib.aerodt_vdt_allocate.restype = ctypes.c_int
    if hasattr(lib, "aerodt_vdt_rotor_limit_v1") and hasattr(lib, "aerodt_vdt_rotor_speed_v1"):
        for method, count in ((lib.aerodt_vdt_rotor_limit_v1, 4), (lib.aerodt_vdt_rotor_speed_v1, 5)):
            method.argtypes = [ctypes.POINTER(_PitchRotor), *([ctypes.c_double] * count)]
            method.restype = ctypes.c_double
    return lib


def _array(values, length):
    if len(values) != length:
        raise ValueError(f"SimpleFlight 입력의 원소 수는 {length}개여야 합니다.")
    return (ctypes.c_double * length)(*values)


class VdtSimpleFlight:
    def __init__(self, inertia):
        self.library = _library()
        self.inertia = _array(inertia, 9)

    def variable_pitch_solver(self, advance, pitch, ct, cp, **motor):
        """One private table snapshot, owned by the two bound calls for this rotor."""
        lib = self.library
        if not (hasattr(lib, "aerodt_vdt_rotor_limit_v1") and hasattr(lib, "aerodt_vdt_rotor_speed_v1")):
            return None
        rows, columns = len(advance), len(pitch)
        if min(rows, columns) < 2 or any(len(grid) != rows or any(len(row) != columns for row in grid)
                                       for grid in (ct, cp)):
            return None

        def flatten(grid):
            return _array([v for row in grid for v in row], rows * columns)

        data = _PitchRotor(rows, columns, _array(advance, rows), _array(pitch, columns), flatten(ct), flatten(cp),
                           **motor)
        view = ctypes.pointer(data)
        return SimpleNamespace(limit=partial(lib.aerodt_vdt_rotor_limit_v1, view),
                               speed_for=partial(lib.aerodt_vdt_rotor_speed_v1, view))

    def torque(self, errors, rate_goal, rates, gains):
        out = (ctypes.c_double * 3)()
        self.library.aerodt_vdt_attitude(
            self.inertia, _array(errors, 3), _array(rate_goal, 3), _array(rates, 3), _array(gains, 3), out
        )
        return tuple(out)

    def allocate(self, columns, target):
        out = (ctypes.c_double * 7)()
        if len(columns) != 7 or any(len(row) != 6 for row in columns):
            raise ValueError("힘 배분에는 각 6개 성분을 가진 7개 구동기 열이 필요합니다.")
        solved = self.library.aerodt_vdt_allocate(
            _array([v for row in columns for v in row], 42), _array(target, 6), out
        )
        return tuple(out), bool(solved)
