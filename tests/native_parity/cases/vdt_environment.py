"""Air, gravity and the place on the Earth of the VDT delivery (environment.py and earth_frames.py)."""
import math
from pathlib import Path
import runpy

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
amount = VDT['amount']
AIR = ('altitude_m', 'temperature_k', 'pressure_pa', 'density_kg_m3', 'gravity_mps2', 'speed_of_sound_ms',
       'dynamic_viscosity_pas', 'kinematic_viscosity_m2s', 'density_altitude_m')
SEOUL = (37.527277, 126.923753, 0.3)


def origin(rng):
    if rng.random() < 0.6:
        return tuple(value + rng.gauss(0, 0.2) for value in SEOUL)
    latitude = rng.choice((0.0, 90.0, -90.0, 89.9999999, -45.0, amount(rng, -90, 90), 200.0))
    return latitude, rng.choice((0.0, 180.0, -180.0, 90.0, amount(rng, -180, 180))), amount(rng, -200, 9000)


def position(rng):
    reach = rng.choice((0.0, 1e-9, 1e-3, 100.0, 1e4, 1e4, 1e6, 2e7))
    return tuple(amount(rng, -reach, reach) if rng.random() < 0.9 else 0.0 for _ in range(3))


def cases(rng, count):
    top = 11000.0
    for altitude in (0.0, -0.0, -3.0, top, math.nextafter(top, 0), math.nextafter(top, 1e9), 20000.0, 20000.5, 1e9,
                     math.nan, math.inf):
        yield 'air', altitude, 37.5
    for latitude in (math.nan, -math.inf, -33.9, 90.0):
        yield 'air', 300.0, latitude
    yield 'place', (90.0, 20.0, 5.0), (0.0, 0.0, 0.0)  # from the axis of the Earth
    yield 'place', (-90.0, 20.0, 5.0), (0.0, 0.0, -50.0)
    yield 'place', (90.0, 0.0, 0.0), (1e-6, 0.0, 0.0)
    while True:
        if rng.random() < 0.5:
            altitude = rng.choice((amount(rng, -50, 1200), amount(rng, -500, 25000)))
            yield 'air', altitude, rng.choice((37.5, 0.0, amount(rng, -90, 90)))
        else:
            yield 'place', origin(rng), position(rng)


def run(case):
    kind, *given = case
    twin = VDT['native']('vdt_rigid_body')
    if kind == 'air':
        altitude, latitude = given
        if twin:
            air = twin.environment(altitude, latitude)
            return air, twin.air_density(altitude)
        state = VDT['delivery']('physic.environment').StandardAtmosphere().state_at(altitude, lat_deg=latitude)
        return {name: getattr(state, name) for name in AIR}, state.density_kg_m3
    start, offset = given
    if twin:
        latitude, longitude, altitude, ecef = twin.place(start, offset)
        return latitude, longitude, altitude, *ecef
    tracker = VDT['delivery']('physic.earth_frames').EarthFrameTracker(*start)
    tracker.set_from_ned(offset)
    return tuple(tracker.as_dict_deg().values())
