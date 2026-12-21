"""
Standard Environment Model
==========================
ISA atmosphere and WGS84 normal-gravity helpers for Dynamic runtime physics.

Author: LV Thang Nguyen
Date: 2026-06-23
"""

from __future__ import annotations

from dataclasses import asdict
from dataclasses import dataclass
import math


SEA_LEVEL_TEMPERATURE_K = 288.15
SEA_LEVEL_PRESSURE_PA = 101325.0
SEA_LEVEL_DENSITY_KG_M3 = 1.225
TEMPERATURE_LAPSE_RATE_K_M = -0.0065
GAS_CONSTANT_AIR_J_KG_K = 287.05287
SPECIFIC_HEAT_RATIO_AIR = 1.4
STANDARD_GRAVITY_MPS2 = 9.80665
TROPOPAUSE_ALTITUDE_M = 11000.0
TROPOPAUSE_TEMPERATURE_K = 216.65
ISA_MODEL_TOP_ALTITUDE_M = 20000.0

SUTHERLAND_REFERENCE_VISCOSITY_PA_S = 1.716e-5
SUTHERLAND_REFERENCE_TEMPERATURE_K = 273.15
SUTHERLAND_CONSTANT_K = 110.4

WGS84_A_M = 6378137.0
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = WGS84_F * (2.0 - WGS84_F)
WGS84_GRAVITY_EQUATOR_MPS2 = 9.7803253359
WGS84_GRAVITY_K = 0.00193185265
WGS84_GRAVITY_M = 0.003449786

# Geographic and Seasonal Atmosphere Constants (Atmospheric Modeling.md §13)
EQUATORIAL_MEAN_TEMPERATURE_K = 300.0
EQUATOR_TO_POLE_DELTA_K = 45.0
MAX_SEASONAL_AMPLITUDE_K = 22.0
NH_PEAK_DAY = 200
DAYS_PER_YEAR = 365.25



@dataclass(frozen=True, slots=True)
class EnvironmentState:
    """Ambient atmosphere and gravity state at one geodetic altitude."""

    altitude_m: float
    latitude_deg: float
    temperature_k: float
    pressure_pa: float
    density_kg_m3: float
    gravity_mps2: float
    speed_of_sound_ms: float
    dynamic_viscosity_pas: float
    kinematic_viscosity_m2s: float
    density_altitude_m: float
    isa_offset_k: float

    def as_dict(self) -> dict[str, float]:
        """Return canonical fields plus common runtime aliases."""
        data = asdict(self)
        data.update(
            {
                "rho": self.density_kg_m3,
                "P_amb": self.pressure_pa,
                "T_amb": self.temperature_k,
                "g": self.gravity_mps2,
                "a": self.speed_of_sound_ms,
                "mu": self.dynamic_viscosity_pas,
                "nu": self.kinematic_viscosity_m2s,
            }
        )
        return data


@dataclass(frozen=True, slots=True)
class WindState:
    """Steady wind vector in local NED coordinates."""

    wind_n_ms: float
    wind_e_ms: float
    wind_d_ms: float = 0.0
    wind_speed_ms: float = 0.0
    wind_from_azimuth_deg: float = 0.0

    @property
    def wind_speed_kts(self) -> float:
        """Return horizontal wind speed in knots."""
        return self.wind_speed_ms / 0.514444

    def as_dict(self) -> dict[str, float]:
        """Return canonical wind fields for runtime telemetry."""
        return {
            "wind_n": self.wind_n_ms,
            "wind_e": self.wind_e_ms,
            "wind_d": self.wind_d_ms,
            "wind_n_ms": self.wind_n_ms,
            "wind_e_ms": self.wind_e_ms,
            "wind_d_ms": self.wind_d_ms,
            "wind_speed_ms": self.wind_speed_ms,
            "wind_speed_kts": self.wind_speed_kts,
            "wind_from_azimuth_deg": self.wind_from_azimuth_deg,
        }


class StandardAtmosphere:
    """International Standard Atmosphere model with WGS84 normal gravity."""

    def __init__(self, isa_offset_k: float = 0.0) -> None:
        """Initialize the ISA model.

        Args:
            isa_offset_k: Uniform ISA temperature offset [K].
        """
        self.isa_offset_k = _finite(isa_offset_k, 0.0)

    @classmethod
    def from_location(
        cls,
        lat_deg: float,
        day_of_year: int,
        **kwargs,
    ) -> StandardAtmosphere:
        """Create an ISA model with latitude/season-derived offset.

        Convenience constructor that calls ``seasonal_isa_offset()``
        and passes the result to ``isa_offset_k``.

        Args:
            lat_deg:     Geodetic latitude [deg].
            day_of_year: Julian day (1–365).
            **kwargs:    Forwarded to ``seasonal_isa_offset()``.
        """
        offset = seasonal_isa_offset(lat_deg, day_of_year, **kwargs)
        return cls(isa_offset_k=offset)

    @classmethod
    def hot_day(cls) -> StandardAtmosphere:
        """MIL-HDBK-310 Hot Day profile (39°C sea level, +24K offset)."""
        return cls(isa_offset_k=24.0)

    @classmethod
    def cold_day(cls) -> StandardAtmosphere:
        """MIL-HDBK-310 Cold Day profile (−35°C sea level, −50K offset)."""
        return cls(isa_offset_k=-50.0)

    @classmethod
    def tropical(cls) -> StandardAtmosphere:
        """MIL-HDBK-310 Tropical profile (35°C sea level, +20K offset)."""
        return cls(isa_offset_k=20.0)

    @classmethod
    def polar(cls) -> StandardAtmosphere:
        """MIL-HDBK-310 Polar profile (−25°C sea level, −40K offset)."""
        return cls(isa_offset_k=-40.0)

    def state_at(self, altitude_m: float, lat_deg: float = 0.0) -> EnvironmentState:
        """Return ISA state at altitude and latitude."""
        altitude = _finite(altitude_m, 0.0)
        latitude = _finite(lat_deg, 0.0)
        atmosphere_altitude = max(
            0.0,
            min(altitude, ISA_MODEL_TOP_ALTITUDE_M),
        )

        temperature_isa, pressure = _isa_temperature_pressure(
            atmosphere_altitude
        )
        temperature = max(1.0, temperature_isa + self.isa_offset_k)
        density = pressure / (GAS_CONSTANT_AIR_J_KG_K * temperature)
        gravity = normal_gravity_wgs84(latitude, altitude)
        sound_speed = speed_of_sound(temperature)
        dynamic_viscosity = dynamic_viscosity_sutherland(temperature)
        kinematic_viscosity = dynamic_viscosity / max(density, 1e-12)
        density_altitude = density_altitude_from_density(density)

        return EnvironmentState(
            altitude_m=altitude,
            latitude_deg=latitude,
            temperature_k=temperature,
            pressure_pa=pressure,
            density_kg_m3=density,
            gravity_mps2=gravity,
            speed_of_sound_ms=sound_speed,
            dynamic_viscosity_pas=dynamic_viscosity,
            kinematic_viscosity_m2s=kinematic_viscosity,
            density_altitude_m=density_altitude,
            isa_offset_k=self.isa_offset_k,
        )


def seasonal_isa_offset(
    lat_deg: float,
    day_of_year: int,
    *,
    t_eq: float = EQUATORIAL_MEAN_TEMPERATURE_K,
    dt_pole: float = EQUATOR_TO_POLE_DELTA_K,
    a_max: float = MAX_SEASONAL_AMPLITUDE_K,
    d_peak_nh: int = NH_PEAK_DAY,
) -> float:
    """Return ΔT_ISA for a given latitude and day-of-year.

    Implements the parametric latitude/season model from
    Atmospheric Modeling.md §13.3–§13.4 (Eqs. 25–28).

    Args:
        lat_deg:     Geodetic latitude in degrees (−90 to +90).
        day_of_year: Julian day (1–365).
        t_eq:        Mean equatorial sea-level temperature [K].
        dt_pole:     Equator-to-pole temperature difference [K].
        a_max:       Maximum seasonal half-amplitude at poles [K].
        d_peak_nh:   Northern Hemisphere peak temperature day.

    Returns:
        ISA temperature offset in Kelvin.
    """
    lat = _finite(lat_deg, 0.0)
    day = int(_finite(day_of_year, 1.0))

    lat_rad = math.radians(abs(lat))
    sin2_lat = math.sin(lat_rad) ** 2

    t_mean = t_eq - dt_pole * sin2_lat
    a_season = a_max * sin2_lat

    d_peak = d_peak_nh if lat >= 0.0 else d_peak_nh - 182

    t_surface = t_mean + a_season * math.cos(
        2.0 * math.pi * (day - d_peak) / DAYS_PER_YEAR
    )
    return t_surface - SEA_LEVEL_TEMPERATURE_K



def steady_wind_from_azimuth(
    speed_ms: float,
    from_azimuth_deg: float,
    wind_down_ms: float = 0.0,
) -> WindState:
    """Return a steady NED wind using aviation "wind from" convention."""
    speed = max(0.0, _finite(speed_ms, 0.0))
    azimuth = _finite(from_azimuth_deg, 0.0) % 360.0
    azimuth_rad = math.radians(azimuth)
    down = _finite(wind_down_ms, 0.0)
    return WindState(
        wind_n_ms=-speed * math.cos(azimuth_rad),
        wind_e_ms=-speed * math.sin(azimuth_rad),
        wind_d_ms=down,
        wind_speed_ms=speed,
        wind_from_azimuth_deg=azimuth,
    )


def normal_gravity_wgs84(lat_deg: float, altitude_m: float = 0.0) -> float:
    """Compute WGS84 normal gravity at geodetic latitude and altitude."""
    lat_rad = math.radians(_finite(lat_deg, 0.0))
    altitude = _finite(altitude_m, 0.0)
    sin_lat = math.sin(lat_rad)
    sin2 = sin_lat * sin_lat

    surface_g = WGS84_GRAVITY_EQUATOR_MPS2 * (
        (1.0 + WGS84_GRAVITY_K * sin2) / math.sqrt(1.0 - WGS84_E2 * sin2)
    )
    altitude_factor = 1.0 - (
        (2.0 / WGS84_A_M)
        * (1.0 + WGS84_F + WGS84_GRAVITY_M - (2.0 * WGS84_F * sin2))
        * altitude
    ) + ((3.0 / (WGS84_A_M * WGS84_A_M)) * altitude * altitude)
    return surface_g * altitude_factor


def speed_of_sound(temperature_k: float) -> float:
    """Return ideal-gas speed of sound for dry air."""
    temperature = max(1.0, _finite(temperature_k, SEA_LEVEL_TEMPERATURE_K))
    return math.sqrt(
        SPECIFIC_HEAT_RATIO_AIR * GAS_CONSTANT_AIR_J_KG_K * temperature
    )


def dynamic_viscosity_sutherland(temperature_k: float) -> float:
    """Return air dynamic viscosity from Sutherland's law."""
    temperature = max(1.0, _finite(temperature_k, SEA_LEVEL_TEMPERATURE_K))
    return (
        SUTHERLAND_REFERENCE_VISCOSITY_PA_S
        * (temperature / SUTHERLAND_REFERENCE_TEMPERATURE_K) ** 1.5
        * (
            (SUTHERLAND_REFERENCE_TEMPERATURE_K + SUTHERLAND_CONSTANT_K)
            / (temperature + SUTHERLAND_CONSTANT_K)
        )
    )


def density_altitude_from_density(density_kg_m3: float) -> float:
    """Return ISA troposphere density altitude for an observed density."""
    density = max(1e-12, _finite(density_kg_m3, SEA_LEVEL_DENSITY_KG_M3))
    exponent = (
        STANDARD_GRAVITY_MPS2
        / (abs(TEMPERATURE_LAPSE_RATE_K_M) * GAS_CONSTANT_AIR_J_KG_K)
    ) - 1.0
    density_ratio = density / SEA_LEVEL_DENSITY_KG_M3
    return (SEA_LEVEL_TEMPERATURE_K / abs(TEMPERATURE_LAPSE_RATE_K_M)) * (
        1.0 - density_ratio ** (1.0 / exponent)
    )


def _isa_temperature_pressure(altitude_m: float) -> tuple[float, float]:
    """Return ISA temperature and pressure through the lower stratosphere."""
    exponent = -STANDARD_GRAVITY_MPS2 / (
        TEMPERATURE_LAPSE_RATE_K_M * GAS_CONSTANT_AIR_J_KG_K
    )
    tropopause_pressure = SEA_LEVEL_PRESSURE_PA * (
        TROPOPAUSE_TEMPERATURE_K / SEA_LEVEL_TEMPERATURE_K
    ) ** exponent

    if altitude_m <= TROPOPAUSE_ALTITUDE_M:
        temperature = SEA_LEVEL_TEMPERATURE_K + (
            TEMPERATURE_LAPSE_RATE_K_M * altitude_m
        )
        pressure = SEA_LEVEL_PRESSURE_PA * (
            temperature / SEA_LEVEL_TEMPERATURE_K
        ) ** exponent
        return temperature, pressure

    decay_rate = STANDARD_GRAVITY_MPS2 / (
        GAS_CONSTANT_AIR_J_KG_K * TROPOPAUSE_TEMPERATURE_K
    )
    pressure = tropopause_pressure * math.exp(
        -decay_rate * (altitude_m - TROPOPAUSE_ALTITUDE_M)
    )
    return TROPOPAUSE_TEMPERATURE_K, pressure


def _finite(value: float, default: float) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return default
    return result if math.isfinite(result) else default
