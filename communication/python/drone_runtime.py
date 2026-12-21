"""Civil DroneSim native bridge. Positions and velocities use local north/east/up."""
import ctypes as ct
import json
import math
import os
from pathlib import Path
import sys
from functools import lru_cache
from threading import Lock


_ROOT = Path(__file__).resolve().parents[2]
_PROFILE = (_ROOT / "digital_twin/model_library/packages/vehicles/air/multirotor"
            / "aerodt_quadrotor/civil_profiles.json")
_VEC3 = ct.c_double * 3
_VEC4 = ct.c_double * 4


@lru_cache(maxsize=1)
def _quad_imu_interval_ns():
    config = json.loads(_PROFILE.with_name("sensors.jsonc").read_text(encoding="utf-8"))
    return next(sensor["sample-interval-ns"] for sensor in config["sensors"]
                if sensor["type"] == "imu" and sensor["enabled"])


def load_profiles():
    """Physical model metadata from the same package compiled into the native target."""
    profiles = json.loads(_PROFILE.read_text(encoding="utf-8"))["models"]
    for name in ("hex_pro", "vtol_pusher", "kp2_mini"):
        path = _PROFILE.parents[1] / name / "model.json"
        model = json.loads(path.read_text(encoding="utf-8"))
        frame = model["links"][0]["inertial"]
        lift = [item for item in model["actuators"] if item["type"] == "rotor"
                and tuple(map(float, item["rotor-settings"]["normal-vector"].split())) == (0, 0, -1)]
        hubs = [tuple(map(float, item["origin"]["xyz"].split()[:2])) for item in lift]
        profiles[name] = {"mass_kg": frame["mass"],
                          "motor_diagonal_m": max(math.dist(a, b) for a in hubs for b in hubs),
                          "body_clearance_m": float(frame["inertia"]["geometry"]["box"]["size"].split()[2]) / 2,
                          "prop_diameter_m": lift[0]["rotor-settings"]["propeller-diameter"],
                          "max_rpm": lift[0]["rotor-settings"]["max-rpm"]}
        front_tilt = model["controller"]["simple-flight-api-settings"].get("front-tilt-control")
        if front_tilt:
            # The airspeed from which the front tiltrotor's controller counts on attached flow over the wing.
            profiles[name]["attached_flow_speed_mps"] = front_tilt["attached_flow_speed_mps"]
    return profiles


class _ModelIdentification(ct.Structure):
    _fields_ = [("model", ct.c_char_p), ("airframe", ct.c_char_p), ("mass_kg", ct.c_double),
                ("step_ns", ct.c_int64), ("powered_rotor_count", ct.c_int32), ("tilt_count", ct.c_int32)]

    @classmethod
    def bind(cls, reader):
        if reader is not None:
            reader.argtypes = [ct.c_void_p, ct.POINTER(cls), ct.c_size_t]
            reader.restype = ct.c_int

    @classmethod
    def read(cls, reader, handle):
        if reader is None:  # An older library can still report its original observations.
            return None
        data = cls()
        if not reader(handle, ct.byref(data), ct.sizeof(data)) or not data.model or not data.airframe:
            raise RuntimeError("Invalid native aircraft identification.")
        return {name: getattr(data, name).decode() if kind is ct.c_char_p else getattr(data, name)
                for name, kind in cls._fields_}


class _Imu(ct.Structure):
    _fields_ = [("sequence", ct.c_uint64), ("time_s", ct.c_double),
                ("orientation_wxyz", _VEC4), ("angular_velocity_radps", _VEC3),
                ("specific_force_mps2", _VEC3)]


class _Gps(ct.Structure):
    _fields_ = [("sequence", ct.c_uint64), ("time_s", ct.c_double),
                ("latitude_deg", ct.c_double), ("longitude_deg", ct.c_double),
                ("altitude_m", ct.c_double), ("velocity_ned_mps", _VEC3),
                ("has_3d_fix", ct.c_int32)]


class _Barometer(ct.Structure):
    _fields_ = [("sequence", ct.c_uint64), ("time_s", ct.c_double), ("pressure_pa", ct.c_double),
                ("altitude_m", ct.c_double)]


class _Magnetometer(ct.Structure):
    _fields_ = [("sequence", ct.c_uint64), ("time_s", ct.c_double), ("heading_deg", ct.c_double),
                ("field_body_ut", _VEC3)]


class _Rangefinder(ct.Structure):
    _fields_ = [("sequence", ct.c_uint64), ("time_s", ct.c_double), ("distance_m", ct.c_double),
                ("valid", ct.c_int32)]


class _Observation(ct.Structure):
    _fields_ = [(name, ct.c_double) for name in (
        "time_s", "north_m", "east_m", "altitude_m", "north_mps", "east_mps",
        "climb_mps", "heading_deg", "pitch_deg", "roll_deg"
    )] + [("rotors_rpm", _VEC4), ("grounded", ct.c_int32), ("imu", _Imu), ("gps", _Gps),
          ("barometer", _Barometer), ("magnetometer", _Magnetometer), ("rangefinder", _Rangefinder)]


class _Propulsion(ct.Structure):
    _fields_ = [("rotors_rpm", ct.c_double * 6), ("wing_lift_n", ct.c_double),
                ("rotor_count", ct.c_int32), ("flight_regime", ct.c_int32)]


class _FrontHinges(ct.Structure):
    _fields_ = [(key, ct.c_double * 2) for key in
                ("tilt_from_vertical_deg", "tilt_target_from_vertical_deg", "tilt_rate_deg_s")]


class _Surfaces(ct.Structure):
    _fields_ = [("angle_deg", ct.c_double * 4), ("count", ct.c_int32)]


@lru_cache(maxsize=8)
def surface_links(model_id):
    """The links of a compiled package that carry lift, in the order the library reports their control surfaces."""
    path = _PROFILE.parents[1] / model_id / "model.json"
    if not path.is_file():
        return ()
    links = json.loads(path.read_text(encoding="utf-8"))["links"]
    return tuple(link["name"] for link in links
                 if link.get("inertial", {}).get("aerodynamics", {}).get("type") == "lift-drag")


_REGIMES = ("hover", "transition_to_cruise", "cruise", "transition_to_hover")


def _sample(sample):
    if not sample.sequence:
        return None
    values = {}
    for name, _ in sample._fields_:
        value = getattr(sample, name)
        values[name] = list(value) if isinstance(value, ct.Array) else value
    if isinstance(sample, _Gps):
        values["has_3d_fix"] = bool(values["has_3d_fix"])
    if isinstance(sample, _Rangefinder):
        values["valid"] = bool(values["valid"])
        if not values["valid"]:
            values["distance_m"] = None
    return values


def _library_path():
    override = os.environ.get("AERODT_DRONE_LIBRARY")
    if override:
        return Path(override)
    if sys.platform == "win32":
        filename = "aerodt_drone_runtime.dll"
    elif sys.platform == "darwin":
        filename = "libaerodt_drone_runtime.dylib"
    else:
        filename = "libaerodt_drone_runtime.so"
    build = _ROOT / "project_support/build"
    release = "aerodt/windows-release" if os.name == "nt" else "aerodt/linux-release"
    directories = (release, "drone_kp2_airframes", "drone_airframes", "drone_sim")
    paths = [build / directory / "bin" / filename for directory in directories]
    return next((path for path in paths if path.is_file()), paths[0])


@lru_cache(maxsize=4)
def _library(path):
    try:
        library = ct.CDLL(str(path))
    except OSError as error:
        raise RuntimeError(f"Cannot load DroneSim native library at {path}. "
                           "Build CMake target aerodt_drone_runtime or set AERODT_DRONE_LIBRARY.") from error
    library.aerodt_drone_error_v1.argtypes = []
    library.aerodt_drone_error_v1.restype = ct.c_char_p
    library.aerodt_drone_create_v1.argtypes = [ct.c_char_p] + [ct.c_double] * 7
    library.aerodt_drone_create_v1.restype = ct.c_void_p
    wind = getattr(library, "aerodt_drone_set_wind_v1", None)
    if wind is not None:
        wind.argtypes = [ct.c_void_p] + [ct.c_double] * 3
        wind.restype = ct.c_int
    library.aerodt_drone_destroy_v1.argtypes = [ct.c_void_p]
    library.aerodt_drone_destroy_v1.restype = None
    _ModelIdentification.bind(getattr(library, "aerodt_drone_model_v1", None))
    library.aerodt_drone_step_v1.argtypes = [ct.c_void_p] + [ct.c_double] * 5
    library.aerodt_drone_step_v1.restype = ct.c_int
    library.aerodt_drone_observe_v1.argtypes = [ct.c_void_p, ct.POINTER(_Observation), ct.c_size_t]
    library.aerodt_drone_observe_v1.restype = ct.c_int
    if hasattr(library, "aerodt_drone_propulsion_v2"):
        library.aerodt_drone_propulsion_v2.argtypes = [ct.c_void_p, ct.POINTER(_Propulsion), ct.c_size_t]
        library.aerodt_drone_propulsion_v2.restype = ct.c_int
        library.aerodt_drone_set_cruise_v2.argtypes = [ct.c_void_p, ct.c_int]
        library.aerodt_drone_set_cruise_v2.restype = ct.c_int
    if hasattr(library, "aerodt_drone_front_tilt_v3"):
        library.aerodt_drone_front_tilt_v3.argtypes = [ct.c_void_p, ct.POINTER(ct.c_double)]
        library.aerodt_drone_front_tilt_v3.restype = ct.c_int
    if hasattr(library, "aerodt_drone_front_hinges_v4"):
        library.aerodt_drone_front_hinges_v4.argtypes = [ct.c_void_p, ct.POINTER(_FrontHinges), ct.c_size_t]
        library.aerodt_drone_front_hinges_v4.restype = ct.c_int
    if hasattr(library, "aerodt_drone_surfaces_v5"):
        library.aerodt_drone_surfaces_v5.argtypes = [ct.c_void_p, ct.POINTER(_Surfaces), ct.c_size_t]
        library.aerodt_drone_surfaces_v5.restype = ct.c_int
    return library


class DroneRuntime:
    """One independently stepped FastPhysics airframe. AGL is zero at skids-on-ground.

    GPS and barometer altitude are body-origin MSL. IMU and magnetic vectors
    are forward/right/down. The rangefinder measures along body down to flat
    ground, up to 40 m. All readings retain their last native sample time.
    """
    def __init__(self, model_id, *, heading_deg=0.0, home=(37.5665, 126.9780, 38.0),
                 wind_ned_mps=(0.0, 0.0, 0.0)):
        if len(home) != 3 or len(wind_ned_mps) != 3:
            raise ValueError("GPS origin and wind must each have three components.")
        self._lock = Lock()
        self._lib = _library(_library_path())
        self.live_wind = getattr(self._lib, "aerodt_drone_set_wind_v1", None)
        self.wind_ned_mps = tuple(wind_ned_mps)
        self._has_propulsion = hasattr(self._lib, "aerodt_drone_propulsion_v2")
        self._tilting_front = model_id == "kp2_mini"
        self._hinges = getattr(self._lib, "aerodt_drone_front_hinges_v4", None) if self._tilting_front else None
        if self._tilting_front and not self._hinges and not hasattr(self._lib, "aerodt_drone_front_tilt_v3"):
            raise RuntimeError("Rebuild aerodt_drone_runtime for the KP2 Mini tiltrotor.")
        if model_id in ("hex_pro", "vtol_pusher") and not self._has_propulsion:
            raise RuntimeError("Rebuild aerodt_drone_runtime for six-rotor and lift-and-cruise support.")
        self._handle = self._lib.aerodt_drone_create_v1(
            model_id.encode("utf-8"), heading_deg, *home, *wind_ned_mps)
        if not self._handle:
            raise ValueError(self._lib.aerodt_drone_error_v1().decode())
        # A winged VTOL's control surfaces by the package's link names. An older library flies without the report.
        self._surface_names = surface_links(model_id)
        self._surfaces = getattr(self._lib, "aerodt_drone_surfaces_v5", None) if self._surface_names else None
        if self._surfaces and self._read_surfaces().count != len(self._surface_names):
            self.close()
            raise RuntimeError("Rebuild aerodt_drone_runtime: its control surfaces differ from the package.")

    def _require_open(self):
        if not self._handle:
            raise RuntimeError("Drone runtime is closed.")

    def _read_surfaces(self):
        report = _Surfaces()
        if not self._surfaces(self._handle, ct.byref(report), ct.sizeof(report)):
            raise RuntimeError(self._lib.aerodt_drone_error_v1().decode())
        return report

    def set_wind(self, velocity):
        with self._lock:
            self._require_open()
            if self.live_wind is None:
                raise ValueError("비행 중 바람을 변경하려면 aerodt_drone_runtime 모듈을 업데이트하세요.")
            if not self.live_wind(self._handle, *velocity):
                raise ValueError(self._lib.aerodt_drone_error_v1().decode())
            self.wind_ned_mps = tuple(velocity)

    def model_info(self):
        with self._lock:
            self._require_open()
            return _ModelIdentification.read(getattr(self._lib, "aerodt_drone_model_v1", None), self._handle)

    def _read_native(self, out):
        if not self._lib.aerodt_drone_observe_v1(self._handle, ct.byref(out), ct.sizeof(out)):
            raise RuntimeError(self._lib.aerodt_drone_error_v1().decode())

    def _observe(self):
        out = _Observation()
        self._read_native(out)
        values = {name: getattr(out, name) for name, kind in out._fields_ if kind is ct.c_double}
        instruments = ("imu", "gps", "barometer", "magnetometer", "rangefinder")
        rpm = list(out.rotors_rpm)
        regime, wing_lift = "hover", 0.0
        if self._has_propulsion:
            prop = _Propulsion()
            if not self._lib.aerodt_drone_propulsion_v2(self._handle, ct.byref(prop), ct.sizeof(prop)):
                raise RuntimeError(self._lib.aerodt_drone_error_v1().decode())
            rpm = list(prop.rotors_rpm[:prop.rotor_count])
            regime, wing_lift = _REGIMES[prop.flight_regime], prop.wing_lift_n
        if self._hinges:
            report = _FrontHinges()
            if not self._hinges(self._handle, ct.byref(report), ct.sizeof(report)):
                raise RuntimeError(self._lib.aerodt_drone_error_v1().decode())
            values["nacelles"] = {key: list(getattr(report, key)) for key, _ in report._fields_}
            values["front_tilt_deg"] = max(0., min(90., 90. - sum(report.tilt_from_vertical_deg) / 2))
        elif self._tilting_front:
            angle = ct.c_double()
            if not self._lib.aerodt_drone_front_tilt_v3(self._handle, ct.byref(angle)):
                raise RuntimeError(self._lib.aerodt_drone_error_v1().decode())
            values["front_tilt_deg"] = angle.value
        if self._surfaces:
            # Degrees with the package's own sign (`control-surface-cl-per-rad`): on the KP2 Mini a positive
            # angle takes lift off the surface, its trailing edge up.
            values["surfaces_deg"] = dict(zip(self._surface_names, self._read_surfaces().angle_deg))
        return {**values, "grounded": bool(out.grounded), "rotors_rpm": rpm,
                "flight_regime": regime, "wing_lift_n": wing_lift,
                "sensors": {name: _sample(getattr(out, name)) for name in instruments}}

    def observe(self):
        with self._lock:
            self._require_open()
            return self._observe()

    def step(self, north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s):
        with self._lock:
            self._require_open()
            if not self._lib.aerodt_drone_step_v1(self._handle, north_mps, east_mps, climb_mps,
                                                  yaw_rate_deg_s, elapsed_s):
                raise ValueError(self._lib.aerodt_drone_error_v1().decode())
            return self._observe()

    def step_camera_imu(self, command, elapsed_s):
        """Hold one velocity command through the same native ticks, collecting each physical IMU sample."""
        if not math.isfinite(elapsed_s) or not 0 <= elapsed_s <= 30:
            raise ValueError("Drone command outside native bounds.")
        with self._lock:
            self._require_open()
            remaining = round(elapsed_s * 1e9)
            out = _Observation()
            self._read_native(out)
            previous = out.imu.sequence
            samples = []
            interval = _quad_imu_interval_ns()
            while remaining:
                duration = min(interval, remaining)
                if not self._lib.aerodt_drone_step_v1(self._handle, *command, duration / 1e9):
                    raise ValueError(self._lib.aerodt_drone_error_v1().decode())
                self._read_native(out)
                imu = out.imu
                if imu.sequence > previous:
                    samples.append((imu.sequence, imu.time_s, *imu.angular_velocity_radps, *imu.specific_force_mps2))
                    previous = imu.sequence
                remaining -= duration
            return self._observe(), samples

    def set_cruise(self, enabled):
        """Request the airborne VTOL's forward cruise or return to lift-rotor hover."""
        if not isinstance(enabled, bool):
            raise ValueError("Cruise command must be a boolean.")
        with self._lock:
            self._require_open()
            if self._has_propulsion:
                if not self._lib.aerodt_drone_set_cruise_v2(self._handle, enabled):
                    raise ValueError(self._lib.aerodt_drone_error_v1().decode())
            elif enabled:
                raise ValueError("Cruise requires the lift-and-cruise VTOL.")
            return self._observe()

    def close(self):
        with self._lock:
            if self._handle:
                self._lib.aerodt_drone_destroy_v1(self._handle)
                self._handle = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()
