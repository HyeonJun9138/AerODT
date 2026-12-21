"""
Piston Engine Module
====================
Mean-value piston engine model for standalone propulsion development.

Author: LV Thang Nguyen
Date: 2026-04-27
"""

from __future__ import annotations

import math
from typing import Any, Dict, Optional

import numpy as np

from dynamic.utils.module import Module


INHG_TO_PA = 3386.38
IN3_TO_M3 = 1.6387064e-5
HP_TO_W = 745.7
LB_PER_KG = 2.2046
SEC_PER_HOUR = 3600.0
R_AIR = 287.3
P_STD = 101325.0
OMEGA_FLOOR = 1.0


MIXTURE_EFFICIENCY_TABLE = np.array(
    [
        [0.05000, 0.00000],
        [0.05137, 0.00862],
        [0.05179, 0.21552],
        [0.05430, 0.48276],
        [0.05842, 0.70690],
        [0.06312, 0.83621],
        [0.06942, 0.93103],
        [0.07786, 1.00000],
        [0.08845, 1.00000],
        [0.09270, 0.98276],
        [0.10120, 0.93103],
        [0.11455, 0.72414],
        [0.12158, 0.45690],
        [0.12435, 0.23276],
        [0.12500, 0.00000],
    ],
    dtype=float,
)


class PistonEngine(Module):
    """JSBSim-compatible mean-value piston engine core.

    The module owns only engine state and shaft-speed integration. Coupling to
    propeller thrust, EPS routing, and aircraft force aggregation is deferred to
    later integration phases.
    """

    def __init__(self) -> None:
        super().__init__()
        self.dt = 0.01

        self.rpm = 0.0
        self.omega = 0.0
        self.throttle = 0.0
        self.mixture = 1.0
        self.magnetos = 3
        self.starter = False
        self.starved = False
        self.fuel_available = True
        self.running = False
        self.cranking = False

        self.map_pa = P_STD
        self.map_inhg = self.map_pa / INHG_TO_PA
        self.p_ram = P_STD
        self.pmep = 0.0
        self.fmep = 0.0
        self.pumping_hp = 0.0
        self.ihp = 0.0
        self.bhp = 0.0
        self.torque = 0.0
        self.q_load = 0.0
        self.dw_dt = 0.0

        self.m_dot_air = 0.0
        self.m_dot_fuel = 0.0
        self.fuel_flow_pph = 0.0
        self.fuel_flow_gph = 0.0
        self.far = 0.0
        self.equivalence_ratio = 0.0
        self.mixture_efficiency = 0.0
        self.vol_efficiency_reduced = 0.0

        self._set_default_config()

    def _set_default_config(self) -> None:
        """Set JSBSim Lycoming-like defaults used when CSV fields are absent."""
        self.motor_type = "PISTON"
        self.minmp = 6.5
        self.maxmp = 28.5
        self.displacement_in3 = 360.0
        self.max_hp = 200.0
        self.cycles = 4.0
        self.idle_rpm = 600.0
        self.max_rpm = 2800.0
        self.minthrottle = 0.0
        self.maxthrottle = 1.0
        self.spark_fail_drop = 0.0
        self.bsfc_sl = 0.42
        self.inertia_engine = 0.15
        self.vol_efficiency = 0.85
        self.compression_ratio = 8.5
        self.stroke_in = 4.375
        self.peak_mean_piston_speed_fps = 100.0
        self.dynamic_fmep = 18400.0
        self.static_fmep = 46500.0
        self.static_friction_hp = 1.5
        self.manifold_pressure_lag = 1.0
        self.ram_air_factor = 1.0
        self.fuel_density_lb_per_gal = 6.02
        self.gamma = 1.3
        self.starter_rpm = 1200.0
        self.starter_torque = 80.0

        self.min_map_pa = self.minmp * INHG_TO_PA
        self.max_map_pa = self.maxmp * INHG_TO_PA
        self.displacement_m3 = self.displacement_in3 * IN3_TO_M3
        self.rated_mean_piston_speed_fps = 1.0
        self.airbox_impedance = 0.0
        self.throttle_impedance = 0.0

    def load_db(self, filename: str) -> None:
        """Load engine parameters and derive SI constants.

        Args:
            filename: Path to the piston engine CSV database.

        Raises:
            ValueError: If the database declares a non-piston motor type.
        """
        super().load_db(filename)
        motor_type = str(self.db.get("motor_type", "PISTON")).upper()
        if motor_type != "PISTON":
            raise ValueError(f"Unsupported motor_type for PistonEngine: {motor_type}")

        self.motor_type = motor_type
        self.minmp = self._db_float("minmp", self.minmp)
        self.maxmp = self._db_float("maxmp", self.maxmp)
        self.displacement_in3 = self._db_float(
            "displacement",
            self.displacement_in3,
        )
        self.max_hp = self._db_float("max_hp", self._db_float("maxhp", self.max_hp))
        self.cycles = self._db_float("cycles", self.cycles)
        self.idle_rpm = self._db_float(
            "idle_rpm",
            self._db_float("idlerpm", self.idle_rpm),
        )
        self.max_rpm = self._db_float(
            "max_rpm",
            self._db_float("maxrpm", self.max_rpm),
        )
        self.minthrottle = self._db_float("minthrottle", self.minthrottle)
        self.maxthrottle = self._db_float("maxthrottle", self.maxthrottle)
        self.spark_fail_drop = self._db_float(
            "spark_fail_drop",
            self._db_float("sparkfaildrop", self.spark_fail_drop),
        )
        self.bsfc_sl = self._db_float("bsfc_sl", self._db_float("bsfc", self.bsfc_sl))
        self.inertia_engine = self._db_float(
            "inertia_engine",
            self.inertia_engine,
        )
        self.vol_efficiency = self._db_float(
            "vol_efficiency",
            self._db_float("volumetric_efficiency", self.vol_efficiency),
        )
        self.compression_ratio = self._db_float(
            "compression_ratio",
            self.compression_ratio,
        )
        self.stroke_in = self._db_float("stroke", self.stroke_in)
        self.peak_mean_piston_speed_fps = self._db_float(
            "peak_mean_piston_speed",
            self._db_float(
                "peak-piston-speed",
                self.peak_mean_piston_speed_fps,
            ),
        )
        self.dynamic_fmep = self._db_float("dynamic_fmep", self.dynamic_fmep)
        self.static_fmep = self._db_float("static_fmep", self.static_fmep)
        self.static_friction_hp = self._db_float(
            "static_friction_hp",
            self._db_float("static-friction", self.static_friction_hp),
        )
        self.manifold_pressure_lag = self._db_float(
            "manifold_pressure_lag",
            self._db_float("man-press-lag", self.manifold_pressure_lag),
        )
        self.ram_air_factor = self._db_float(
            "ram_air_factor",
            self._db_float("ram-air-factor", self.ram_air_factor),
        )
        self.fuel_density_lb_per_gal = self._db_float(
            "fuel_density_lb_per_gal",
            self.fuel_density_lb_per_gal,
        )
        self.gamma = self._db_float("gamma", self.gamma)
        self.starter_rpm = self._db_float("starter_rpm", 2.0 * self.idle_rpm)
        self.starter_torque = self._db_float(
            "starter_torque",
            max(1.0, 0.4 * self.max_hp * HP_TO_W / self._omega_from_rpm(self.max_rpm)),
        )

        self._derive_constants()
        self.map_pa = self.min_map_pa
        self.map_inhg = self.map_pa / INHG_TO_PA
        self.update_vars()

    def set_timestep(self, dt: float) -> None:
        """Set the integration timestep in seconds."""
        if dt <= 0.0:
            raise ValueError("PistonEngine timestep must be positive")
        self.dt = float(dt)

    def initialize(self, initial_state: Optional[Dict[str, Any]] = None) -> None:
        """Initialize RPM, manifold pressure, running state, and vars.

        Args:
            initial_state: Optional state override. Recognized keys include
                ``rpm``, ``map_pa``, ``throttle``, ``mixture``, ``magnetos``,
                and ``running``.
        """
        initial_state = initial_state or {}
        self.rpm = float(initial_state.get("rpm", self.idle_rpm))
        self.omega = self._omega_from_rpm(self.rpm)
        self.throttle = self._clamp(
            float(initial_state.get("throttle", self.minthrottle)),
            self.minthrottle,
            self.maxthrottle,
        )
        self.mixture = self._clamp(float(initial_state.get("mixture", 1.0)), 0.0, 1.5)
        self.magnetos = self._clamp_int(int(initial_state.get("magnetos", 3)), 0, 3)
        self.starter = bool(initial_state.get("starter", False))
        self.starved = bool(initial_state.get("starved", False))
        self.fuel_available = not self.starved
        self.cranking = self.starter
        self.running = bool(
            initial_state.get("running", self.rpm >= 0.8 * self.idle_rpm),
        )
        self.map_pa = float(initial_state.get("map_pa", self.min_map_pa))
        self.map_inhg = self.map_pa / INHG_TO_PA
        self.q_load = 0.0
        self.dw_dt = 0.0
        self.update_vars()

    def run_control(
        self,
        throttle: float,
        mixture: float = 1.0,
        magnetos: int = 3,
        starter: bool = False,
        fuel_available: bool = True,
        starved: bool = False,
    ) -> None:
        """Store pilot and engine controls.

        Args:
            throttle: Normalized throttle command.
            mixture: Normalized mixture command. Values above one represent
                over-rich operation for test and model-development use.
            magnetos: JSBSim magneto selector, 0 off, 1 left, 2 right, 3 both.
            starter: Starter engagement flag.
            fuel_available: Whether the external fuel system can feed fuel.
            starved: Explicit starvation flag from the fuel system.
        """
        self.throttle = self._clamp(float(throttle), self.minthrottle, self.maxthrottle)
        self.mixture = self._clamp(float(mixture), 0.0, 1.5)
        self.magnetos = self._clamp_int(int(magnetos), 0, 3)
        self.starter = bool(starter)
        self.starved = bool(starved) or not bool(fuel_available)
        self.fuel_available = not self.starved
        self.cranking = self.starter
        self.update_vars()

    def run(
        self,
        P_amb: float,
        T_amb: float,
        rho: float,
        inflow: float = 0.0,
    ) -> None:
        """Compute current manifold, fuel, power, torque, and blackboard vars.

        Args:
            P_amb: Ambient static pressure [Pa].
            T_amb: Ambient static temperature [K].
            rho: Ambient air density [kg/m^3].
            inflow: Inlet/freestream speed used for ram pressure [m/s].
        """
        P_amb = max(float(P_amb), 1.0)
        T_amb = max(float(T_amb), 1.0)
        rho = max(float(rho), 0.0)
        inflow = float(inflow)

        self.p_ram = P_amb + self.ram_air_factor * 0.5 * rho * inflow ** 2
        self._update_map(P_amb)
        self._update_airflow(P_amb, T_amb)
        self._update_fuel_flow(P_amb)
        self._update_running_state()
        self._update_power()
        self.update_vars()

    def integrate_rpm(self, Q_load: float, Ixx_prop: float = 0.0) -> None:
        """Integrate engine speed from engine and external load torque.

        Args:
            Q_load: Resistive torque applied by the propeller/load [N m].
            Ixx_prop: Propeller/load polar inertia reflected to the shaft
                [kg m^2].
        """
        self.q_load = float(Q_load)
        inertia = max(self.inertia_engine + float(Ixx_prop), 1e-6)
        self.dw_dt = (self.torque - self.q_load) / inertia
        self.omega = max(0.0, self.omega + self.dw_dt * self.dt)
        self.rpm = self.omega * 60.0 / (2.0 * math.pi)
        self.update_vars()

    def update_vars(self) -> None:
        """Publish the current blackboard state."""
        self.vars = {
            "rpm": self.rpm,
            "omega": self.omega,
            "map_pa": self.map_pa,
            "map_inhg": self.map_inhg,
            "p_ram": self.p_ram,
            "m_dot_air": self.m_dot_air,
            "m_dot_fuel": self.m_dot_fuel,
            "fuel_flow_pph": self.fuel_flow_pph,
            "fuel_flow_gph": self.fuel_flow_gph,
            "far": self.far,
            "equivalence_ratio": self.equivalence_ratio,
            "mixture_efficiency": self.mixture_efficiency,
            "ihp": self.ihp,
            "pumping_hp": self.pumping_hp,
            "bhp": self.bhp,
            "torque": self.torque,
            "running": self.running,
            "cranking": self.cranking,
            "starved": self.starved,
            "fuel_available": self.fuel_available,
            "magnetos": self.magnetos,
            "throttle": self.throttle,
            "mixture": self.mixture,
            "pmep": self.pmep,
            "fmep": self.fmep,
            "vol_efficiency_reduced": self.vol_efficiency_reduced,
            "q_load": self.q_load,
            "dw_dt": self.dw_dt,
            "overspeed": self.rpm > self.max_rpm,
        }

    def _derive_constants(self) -> None:
        """Convert database constants and calibrate manifold impedances."""
        self.min_map_pa = self.minmp * INHG_TO_PA
        self.max_map_pa = min(self.maxmp, 29.9) * INHG_TO_PA
        self.displacement_m3 = self.displacement_in3 * IN3_TO_M3

        self.rated_mean_piston_speed_fps = max(
            self.max_rpm * self.stroke_in / 360.0,
            1e-6,
        )
        ze_rated = self.peak_mean_piston_speed_fps
        ze_rated /= self.rated_mean_piston_speed_fps

        self.airbox_impedance = self._db_float(
            "air_intake_impedance_factor",
            self._db_float(
                "air-intake-impedance-factor",
                (P_STD * ze_rated / self.max_map_pa) - ze_rated,
            ),
        )
        idle_mean_piston_speed = max(self.idle_rpm * self.stroke_in / 360.0, 1e-6)
        self.throttle_impedance = (
            self.peak_mean_piston_speed_fps / idle_mean_piston_speed
        )
        self.throttle_impedance *= P_STD / max(self.min_map_pa, 1.0) - 1.0
        self.throttle_impedance -= self.airbox_impedance
        self.throttle_impedance = max(self.throttle_impedance, 0.0)

    def _update_map(self, P_amb: float) -> None:
        """Update naturally aspirated manifold pressure."""
        mean_piston_speed_fps = self.rpm * self.stroke_in / 360.0
        if mean_piston_speed_fps > 0.0:
            ze = self.peak_mean_piston_speed_fps / mean_piston_speed_fps
        else:
            ze = 999999.0

        throttle_fraction = self._normalized_throttle()
        z_throttle = (1.0 - throttle_fraction) ** 2 * self.throttle_impedance
        denominator = max(ze + self.airbox_impedance + z_throttle, 1e-9)
        map_coefficient = self._clamp(ze / denominator, 0.0, 1.0)
        target_map = max(0.0, self.p_ram * map_coefficient)
        target_map = min(target_map, self.p_ram)

        lag = max(self.manifold_pressure_lag, 0.0)
        if lag > self.dt:
            self.map_pa += (target_map - self.map_pa) * self.dt / lag
        else:
            self.map_pa = target_map

        self.map_inhg = self.map_pa / INHG_TO_PA
        self.pmep = (self.map_pa - P_amb) * self.vol_efficiency

    def _update_airflow(self, P_amb: float, T_amb: float) -> None:
        """Update engine air mass flow from MAP, RPM, and displacement."""
        if self.map_pa < 1.0:
            pressure_ratio = self.compression_ratio
        else:
            pressure_ratio = P_amb / self.map_pa
        pressure_ratio = min(pressure_ratio, self.compression_ratio)

        if self.compression_ratio > 1.0:
            ve_correction = (self.gamma - 1.0) / self.gamma
            ve_correction += (
                self.compression_ratio - pressure_ratio
            ) / (self.gamma * (self.compression_ratio - 1.0))
        else:
            ve_correction = 1.0

        self.vol_efficiency_reduced = self.vol_efficiency * max(ve_correction, 0.0)
        swept_volume_rate = self.displacement_m3 * (self.rpm / 60.0) / 2.0
        rho_manifold = self.map_pa / (R_AIR * T_amb)
        self.m_dot_air = max(
            0.0,
            swept_volume_rate * self.vol_efficiency_reduced * rho_manifold,
        )

    def _update_fuel_flow(self, P_amb: float) -> None:
        """Update fuel flow, FAR, and mixture efficiency."""
        if self.starved or self.mixture <= 0.0 or self.m_dot_air <= 0.0:
            self.equivalence_ratio = 0.0
            self.m_dot_fuel = 0.0
            self.far = 0.0
            self.fuel_flow_pph = 0.0
            self.fuel_flow_gph = 0.0
            self.mixture_efficiency = 0.0
            return

        self.equivalence_ratio = 1.3 * self.mixture * P_STD / P_amb
        self.m_dot_fuel = self.m_dot_air * self.equivalence_ratio / 14.7
        self.far = self.m_dot_fuel / self.m_dot_air
        self.fuel_flow_pph = self.m_dot_fuel * LB_PER_KG * SEC_PER_HOUR
        self.fuel_flow_gph = self.fuel_flow_pph / self.fuel_density_lb_per_gal
        self.mixture_efficiency = float(
            np.interp(
                self.far,
                MIXTURE_EFFICIENCY_TABLE[:, 0],
                MIXTURE_EFFICIENCY_TABLE[:, 1],
            ),
        )

    def _update_running_state(self) -> None:
        """Update engine running/cranking state from spark, fuel, and RPM."""
        has_spark = self.magnetos != 0
        has_fuel = self.m_dot_fuel > 0.0
        self.cranking = self.starter

        if self.running:
            if not has_spark or not has_fuel:
                self.running = False
            if self.rpm < 0.8 * self.idle_rpm:
                self.running = False
        elif has_spark and has_fuel:
            if self.rpm > 0.8 * self.idle_rpm or self.starter:
                self.running = True

    def _update_power(self) -> None:
        """Update indicated HP, pumping loss, brake HP, and torque."""
        magneto_multiplier = self._magneto_multiplier()
        mean_piston_speed_fps = self.rpm * self.stroke_in / 360.0
        self.fmep = -self.dynamic_fmep * mean_piston_speed_fps * 0.3048
        self.fmep -= self.static_fmep

        self.ihp = 0.0
        if self.running and magneto_multiplier > 0.0 and self.fuel_flow_pph > 0.0:
            self.ihp = self.fuel_flow_pph / max(self.bsfc_sl, 1e-9)
            self.ihp *= self.mixture_efficiency * magneto_multiplier
            self.ihp -= self.static_friction_hp

        self.pumping_hp = ((self.pmep + self.fmep) * self.displacement_m3 * self.rpm)
        self.pumping_hp /= max(self.cycles * 22371.0, 1e-9)

        self.bhp = self.ihp + self.pumping_hp
        if not self.running or self.bhp < 0.0:
            self.bhp = 0.0

        if self.starter and not self.running and self.rpm < self.starter_rpm:
            torque_fraction = 1.0 - self.rpm / max(self.starter_rpm, 1.0)
            starter_hp = self.starter_torque * torque_fraction * self.omega
            starter_hp /= HP_TO_W
            self.bhp = max(self.bhp, starter_hp)

        self.torque = self.bhp * HP_TO_W / max(self.omega, OMEGA_FLOOR)

    def _magneto_multiplier(self) -> float:
        """Return the power multiplier for the active magneto selection."""
        if self.magnetos == 0:
            return 0.0
        if self.magnetos == 3:
            return 1.0
        return max(0.0, 1.0 - self.spark_fail_drop)

    def _normalized_throttle(self) -> float:
        """Return throttle normalized between configured min and max."""
        span = self.maxthrottle - self.minthrottle
        if span <= 0.0:
            return self._clamp(self.throttle, 0.0, 1.0)
        return self._clamp((self.throttle - self.minthrottle) / span, 0.0, 1.0)

    def _db_float(self, key: str, default: float) -> float:
        """Read a float database value with a default."""
        value = self.db.get(key, default)
        try:
            return float(value)
        except (TypeError, ValueError):
            return float(default)

    @staticmethod
    def _omega_from_rpm(rpm: float) -> float:
        """Convert RPM to angular speed [rad/s]."""
        return float(rpm) * 2.0 * math.pi / 60.0

    @staticmethod
    def _clamp(value: float, lower: float, upper: float) -> float:
        """Clamp a floating-point value."""
        return max(lower, min(upper, value))

    @staticmethod
    def _clamp_int(value: int, lower: int, upper: int) -> int:
        """Clamp an integer value."""
        return max(lower, min(upper, value))
