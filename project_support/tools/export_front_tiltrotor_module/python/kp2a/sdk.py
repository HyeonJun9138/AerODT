"""ctypes adapter only; all flight dynamics/control remain in the supplied C++."""
import ctypes as C
import json
import math
from pathlib import Path
import sys
from .native_pilot import NativePilotLibrary

BUNDLE = Path(__file__).resolve().parents[2]
PILOT_FIELDS = ("time_s", "north_m", "east_m", "down_m", "vn_mps", "ve_mps", "vd_mps",
                "yaw_deg", "pitch_deg", "roll_deg", "tilt_mean_deg", "wing_blend",
                "speed_mps", "grounded", "waypoint_index", "rotor_mean_radps", "complete")
MANUAL_FIELDS = PILOT_FIELDS[:11] + ("rotor_mean_radps", "grounded")


def library_path(kind):
    if kind not in ("pilot", "manual"):
        raise ValueError("kind must be pilot or manual")
    name = f"aerodt_uam_{kind}_front_tiltrotor_operational"
    filename = name + ".dll" if sys.platform == "win32" else "lib" + name + (
        ".dylib" if sys.platform == "darwin" else ".so")
    path = BUNDLE / "bin" / filename
    if not path.is_file():
        raise FileNotFoundError(f"Build and install this bundle first: {path}")
    return path


def create_pilot(waypoints, yaw_deg=0, landing_yaw_deg=0, tuning=None):
    """Six columns: north_m, east_m, down_m, speed_mps, wing 0/1, capture_m."""
    return NativePilotLibrary(library_path("pilot")).create(
        waypoints, yaw_deg, landing_yaw_deg, tuning)


def pilot_state(values):
    return dict(zip(PILOT_FIELDS, values))


def manual_state(values):
    return dict(zip(MANUAL_FIELDS, values))


class ManualFlight:
    """Existing attitude-assisted manual controller, not a raw motor command API."""
    def __init__(self, yaw_deg=0, operating_speed_mps=40):
        self.handle = None
        if not math.isfinite(yaw_deg):
            raise ValueError("yaw_deg must be finite")
        self.lib = C.CDLL(str(library_path("manual")))
        declarations = {
            "error": (C.c_char_p, []),
            "create": (C.c_void_p, [C.c_double]),
            "step_v2": (C.c_int, [C.c_void_p, C.POINTER(C.c_double), C.c_int, C.POINTER(C.c_double)]),
            "guidance": (C.c_int, [C.c_void_p, C.c_int, C.c_double, C.c_double, C.c_double]),
            "operating_speed": (C.c_int, [C.c_void_p, C.c_double]),
            "collective": (C.c_double, [C.c_void_p]),
            "actuator_observation_v1": (C.c_char_p, [C.c_void_p]),
            "destroy": (None, [C.c_void_p]),
        }
        for name, (result, arguments) in declarations.items():
            fn = getattr(self.lib, "aerodt_manual_" + name)
            fn.restype, fn.argtypes = result, arguments
        self.handle = self.lib.aerodt_manual_create(yaw_deg)
        if not self.handle:
            raise self._error()
        try:
            self.operating_speed(operating_speed_mps)
        except BaseException:
            self.close()
            raise
        self.output = (C.c_double * 13)()

    def _error(self):
        return RuntimeError((self.lib.aerodt_manual_error() or b"native manual failure").decode("utf-8"))

    def _open(self):
        if not self.handle:
            raise RuntimeError("manual flight is closed")

    def step(self, throttle=.1, roll=0, pitch=0, wing=False, yaw=0, steps=25):
        self._open()
        if not isinstance(steps, int) or not 0 <= steps <= 25:
            raise ValueError("steps must be an integer in 0..25, each step is 0.004 s")
        command = (C.c_double * 5)(throttle, roll, pitch, float(wing), yaw)
        if not self.lib.aerodt_manual_step_v2(self.handle, command, steps, self.output):
            raise self._error()
        return tuple(self.output)

    def guidance(self, enabled, heading=0, down=0, speed=40):
        self._open()
        if not self.lib.aerodt_manual_guidance(self.handle, int(enabled), heading, down, speed):
            raise self._error()

    def operating_speed(self, speed):
        self._open()
        if not self.lib.aerodt_manual_operating_speed(self.handle, speed):
            raise self._error()

    def actuator_observation(self):
        self._open()
        value = self.lib.aerodt_manual_actuator_observation_v1(self.handle)
        return json.loads(value) if value else None

    def collective(self):
        self._open()
        return self.lib.aerodt_manual_collective(self.handle)

    def close(self):
        if self.handle:
            self.lib.aerodt_manual_destroy(self.handle)
            self.handle = None

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()

    def __del__(self):
        self.close()
