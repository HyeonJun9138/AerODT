"""A single connection's KP2 six-DOF plant, driven from a fixed simulation clock.

The flight is C++: include/aerodt/engine/runtime/runtime_vdt_kp2.hpp (this plant) and flown_kp2.hpp (what every KP-2 in flight
has in common). JSBSim is a Python package, so the aircraft is loaded into it here.
"""

from math import radians

from engine.simulation.control.simple_flight.vdt_controller import Kp2Controller
from engine.simulation.vdt_electric import Battery, ElectricDrive
from foundation.native import load
from models.vdt_kp2 import Kp2Definition, definition, PACKAGE, SURFACE_LIMIT, XML_SURFACES

_flown = load('flown_kp2')
_native = load('runtime_vdt_kp2')
FT = 0.3048
SURFACE = XML_SURFACES
CONTROL_DT = _flown.CONTROL_DT
ticks_per_control = _flown.ticks_per_control
physics_steps = _flown.physics_steps
wind_at = _flown.wind_at
WindProgram = _flown.WindProgram
gps_latitude = _native.gps_latitude


class Kp2Runtime(_native.Kp2Runtime):
    """`fdm` is the plant itself, `model` the aircraft, `controller` the law that flies it."""

    def __init__(
        self,
        identifier,
        control_factory,
        *,
        heading_deg=0.0,
        home=(37.0, 127.0, 0.0),
        wind_ned_mps=(0.0, 0.0, 0.0),
        wind_profile="steady",
        aero_setup="flight_trim",
        aero_source=None,
        original_fdm=None,
        package=PACKAGE,
        wind_field=None,
    ):
        # `wind_field(time_s)` answers the air's velocity (north, east, down) itself; the profile then only names it.
        wind = _flown.Kp2Wind(wind_ned_mps, wind_profile, wind_field)
        if original_fdm is None:
            try:
                from jsbsim import FGFDMExec
            except ImportError as error:
                raise RuntimeError("대시보드 Python 환경에 JSBSim 1.2.3을 설치하세요.") from error
        else:
            FGFDMExec = original_fdm
        powertrain = "kfds" if original_fdm else "python"
        self.model = m = (definition(identifier, powertrain) if package == PACKAGE
                          else Kp2Definition(identifier, package, powertrain=powertrain))
        self.fdm = f = FGFDMExec(str(package))
        f.set_debug_level(0)
        dt = 0.001 if original_fdm else 0.004
        f.set_dt(dt)
        f["vdt/reference-shift-chords"] = 0.0
        if not f.load_model(identifier):
            raise RuntimeError("KP2 기체 정의를 불러오지 못했습니다.")
        if aero_setup not in ("flight_trim", "source"):
            raise ValueError("공력 설정을 확인하세요.")
        shift = m.estimated_pitch_shift(aero_source) if aero_setup == "flight_trim" else 0.
        f["vdt/reference-shift-chords"] = shift
        stand = _native.Kp2Stand(f, home=home, heading_deg=heading_deg, clearance_m=m.clearance, wind=wind, dt=dt)
        self.controller = Kp2Controller(m, control_factory(stand.inertia), radians(heading_deg),
                                        control_ticks=ticks_per_control(dt))
        if original_fdm:
            from engine.simulation.vdt_original_drive import OriginalBattery, OriginalDrive

            self.battery = OriginalBattery(f)
            self.drives = [OriginalDrive(m, f, i) for i in range(4)]
        else:
            self.battery = Battery(m.battery)
            self.drives = [ElectricDrive(m) for _ in range(4)]
        super().__init__(f, stand, identifier=identifier, original=bool(original_fdm), dt=dt, reference_shift=shift, model=m,
                         profile=m.profile, controller=self.controller, battery=self.battery, drives=self.drives, wind=wind,
                         ground_effect=aero_setup != "source")
        self.catalog = frozenset(self._properties())

    def feedback(self):
        """What the control law gets to see of this moment."""
        return self._feedback(self.drives[0].available_rps)

    def close(self):
        self._close()
        self.drives.clear()
        self.battery = None
        self.fdm = None
