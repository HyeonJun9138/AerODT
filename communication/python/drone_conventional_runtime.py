"""Civil runway trainer v1 with optional v2 load readings. Local position uses north/east/up."""
import ctypes as ct
from functools import lru_cache
import json
import os
from pathlib import Path
import sys
from threading import Lock

from communication.python.drone_runtime import (
    _Barometer, _Gps, _Imu, _Magnetometer, _ModelIdentification, _Rangefinder, _sample,
)


_ROOT = Path(__file__).resolve().parents[2]
_PROFILE = _ROOT / "digital_twin/model_library/packages/vehicles/air/civil_fixed_wing/1.0.0/profiles.json"
_PHASES = ("parked", "ground_roll", "airborne", "landing_roll")
_INSTRUMENTS = (("imu", _Imu), ("gps", _Gps), ("barometer", _Barometer),
                ("magnetometer", _Magnetometer), ("rangefinder", _Rangefinder))


def load_profiles():
    """Return model metadata from the versioned package compiled into the library."""
    return json.loads(_PROFILE.read_text(encoding="utf-8"))["models"]


class _Observation(ct.Structure):
    _fields_ = [(key, ct.c_double) for key in (
        "time_s", "north_m", "east_m", "altitude_m", "north_mps", "east_mps", "climb_mps",
        "heading_deg", "pitch_deg", "roll_deg", "prop_rpm", "throttle", "airspeed_mps",
        "ground_speed_mps", "along_runway_m", "cross_runway_m", "battery_pct", "alpha_deg",
    )] + [(key, ct.c_int32) for key in ("grounded", "on_runway", "stalled", "flight_phase", "prop_count")
          ] + list(_INSTRUMENTS)


class _RunwayLoads(ct.Structure):
    _fields_ = [(key, ct.c_double) for key in (
        "aileron_deg", "elevator_deg", "rudder_deg", "thrust_n",
        "normal_n", "longitudinal_n", "lateral_n", "grip_n",
    )]


def _library_path():
    override = os.environ.get("AERODT_DRONE_CONVENTIONAL_LIBRARY")
    if override:
        return Path(override)
    if os.name == "nt":
        name = "aerodt_drone_conventional_runtime.dll"
    elif sys.platform == "darwin":
        name = "libaerodt_drone_conventional_runtime.dylib"
    else:
        name = "libaerodt_drone_conventional_runtime.so"
    builds = _ROOT / "project_support/build"
    release = "aerodt/windows-release" if os.name == "nt" else "aerodt/linux-release"
    directories = (release, "drone_kp2_runway", "drone_conventional", "drone_sim")
    paths = [builds / directory / "bin" / name for directory in directories]
    return next((path for path in paths if path.is_file()), paths[0])


@lru_cache(maxsize=4)
def _library(path):
    try:
        library = ct.CDLL(str(path))
    except OSError as error:
        raise RuntimeError(f"Cannot load conventional flight library at {path}. "
                           "Build aerodt_drone_conventional_runtime or set AERODT_DRONE_CONVENTIONAL_LIBRARY.") from error
    library.aerodt_conventional_error_v1.argtypes = []
    library.aerodt_conventional_error_v1.restype = ct.c_char_p
    library.aerodt_conventional_create_v1.argtypes = [ct.c_char_p] + [ct.c_double] * 9
    library.aerodt_conventional_create_v1.restype = ct.c_void_p
    wind = getattr(library, "aerodt_conventional_set_wind_v1", None)
    if wind is not None:
        wind.argtypes = [ct.c_void_p] + [ct.c_double] * 3
        wind.restype = ct.c_int
    library.aerodt_conventional_step_v1.argtypes = [ct.c_void_p] + [ct.c_double] * 5
    library.aerodt_conventional_step_v1.restype = ct.c_int
    library.aerodt_conventional_observe_v1.argtypes = [ct.c_void_p, ct.POINTER(_Observation), ct.c_size_t]
    library.aerodt_conventional_observe_v1.restype = ct.c_int
    loads = getattr(library, "aerodt_conventional_loads_v2", None)
    if loads is not None:
        loads.argtypes = [ct.c_void_p, ct.POINTER(_RunwayLoads), ct.c_size_t]
        loads.restype = ct.c_int
    library.aerodt_conventional_destroy_v1.argtypes = [ct.c_void_p]
    library.aerodt_conventional_destroy_v1.restype = None
    _ModelIdentification.bind(getattr(library, "aerodt_conventional_model_v1", None))
    return library


class ConventionalDroneRuntime:
    """Independent fixed-step runway aircraft. Positive pitch raises the nose, roll and yaw turn right."""

    def __init__(self, model_id, *, heading_deg=0.0, home=(0.0, 0.0, 0.0),
                 wind_ned_mps=(0.0, 0.0, 0.0), runway_length_m=160.0, runway_width_m=30.0):
        if len(home) != 3 or len(wind_ned_mps) != 3:
            raise ValueError("Home and wind must each have three components.")
        self.wind_ned_mps = tuple(wind_ned_mps)
        self._runway_actuators = load_profiles().get(model_id, {}).get("runway_actuators")
        self._lock = Lock()
        self._lib = _library(_library_path())
        self.live_wind = getattr(self._lib, "aerodt_conventional_set_wind_v1", None)
        self._loads = getattr(self._lib, "aerodt_conventional_loads_v2", None)
        self._handle = self._lib.aerodt_conventional_create_v1(
            model_id.encode(), heading_deg, *home, *self.wind_ned_mps, runway_length_m, runway_width_m)
        if not self._handle:
            raise ValueError(self._error())

    def _error(self):
        return self._lib.aerodt_conventional_error_v1().decode()

    def _require_open(self):
        if not self._handle:
            raise RuntimeError("Conventional flight runtime is closed.")

    def set_wind(self, velocity):
        with self._lock:
            self._require_open()
            if self.live_wind is None:
                raise ValueError("비행 중 바람을 변경하려면 aerodt_drone_conventional_runtime 모듈을 업데이트하세요.")
            if not self.live_wind(self._handle, *velocity):
                raise ValueError(self._error())
            self.wind_ned_mps = tuple(velocity)

    def model_info(self):
        with self._lock:
            self._require_open()
            reader = getattr(self._lib, "aerodt_conventional_model_v1", None)
            return _ModelIdentification.read(reader, self._handle)

    def _observe(self):
        out = _Observation()
        if not self._lib.aerodt_conventional_observe_v1(self._handle, ct.byref(out), ct.sizeof(out)):
            raise RuntimeError(self._error())
        values = {key: getattr(out, key) for key, kind in out._fields_ if kind is ct.c_double}
        if self._loads is not None:
            loads = _RunwayLoads()
            if not self._loads(self._handle, ct.byref(loads), ct.sizeof(loads)):
                raise RuntimeError(self._error())
            values["runway_loads"] = {key: getattr(loads, key) for key, _ in loads._fields_}
        rotors = [out.prop_rpm] * out.prop_count
        if self._runway_actuators:
            layout = self._runway_actuators
            rotors = [out.prop_rpm if rotor in layout["powered_rotors"] else 0.0 for rotor in layout["rotor_order"]]
            values["front_tilt_deg"] = layout["front_tilt_deg"]
        return {**values, "rotors_rpm": rotors, "grounded": bool(out.grounded),
                "on_runway": bool(out.on_runway), "stalled": bool(out.stalled),
                "flight_phase": _PHASES[out.flight_phase],
                "sensors": {key: _sample(getattr(out, key)) for key, _ in _INSTRUMENTS}}

    def observe(self):
        with self._lock:
            self._require_open()
            return self._observe()

    def step(self, throttle, pitch, roll, yaw, elapsed_s):
        with self._lock:
            self._require_open()
            if not self._lib.aerodt_conventional_step_v1(self._handle, throttle, pitch, roll, yaw, elapsed_s):
                raise ValueError(self._error())
            return self._observe()

    def close(self):
        with self._lock:
            if self._handle:
                self._lib.aerodt_conventional_destroy_v1(self._handle)
                self._handle = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()
