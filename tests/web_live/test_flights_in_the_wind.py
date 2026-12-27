"""A wing turns and stays up by its speed through the air, while the speeds of a route are speeds over the ground.

Before 2026-12-27 a bend with the wind from behind was flown on a wing too slow for it. The quad tiltrotor sank by 500 m, others
flew straight on for kilometres.
"""
import math

import pytest

from tests.web_live.guidance_models import flight_model

OF_A_DAY = ('conventional1600', 'front_tiltrotor_operational', 'joby_tiltrotor', 'amvlab_tiltrotor', 'kp2a_tiltrotor')
TUNING = [.7, .35, 8, 20, 100, 1, 8, 2.54, 1.2, .6, 1, 1, 8, 23, 26, 10, .7]
HEIGHT_M = 300.


def way_round(bend_deg):
    """Up, 3.5 km straight on, round the bend, 2.5 km on and down."""
    north, east = math.cos(math.radians(bend_deg)), math.sin(math.radians(bend_deg))
    on = lambda along_m, height_m, *rest: (4500.+along_m*north, along_m*east, -height_m, *rest)
    return [(0, 0, -30, 2, 0, 8), (1000, 0, -HEIGHT_M, 45, 1, 150), on(0., HEIGHT_M, 38, 1, 150), on(2500., HEIGHT_M, 45, 1, 150),
            on(2800., 120., 10, 0, 60), on(2900., 0., 2, 0, 8)]


def beside(way, north, east):
    """How far it is from the nearest leg."""
    nearest = math.inf
    for (a, b, *_), (c, d, *_) in zip(way, way[1:]):
        length = (c-a)**2+(d-b)**2
        along = min(1., max(0., ((north-a)*(c-a)+(east-b)*(d-b))/length)) if length else 0.
        nearest = min(nearest, math.hypot(north-a-along*(c-a), east-b-along*(d-b)))
    return nearest


@pytest.mark.parametrize('name', OF_A_DAY)
@pytest.mark.parametrize('bend_deg,wind_mps,blows_to_deg', [(30, 8, 0), (30, 10, 0), (60, 8, 60)])
def test_a_bend_with_the_wind_from_behind_is_flown_round_at_its_height(name, bend_deg, wind_mps, blows_to_deg):
    library, way = flight_model(name), way_round(bend_deg)
    weather = {'version': 1, 'temperature_c': 0, 'pressure_hpa': 1013.25, 'wind_north_mps': wind_mps*math.cos(math.radians(blows_to_deg)),
               'wind_east_mps': wind_mps*math.sin(math.radians(blows_to_deg)), 'rain_mm_h': 0, 'snow_water_mm_h': 0}
    flight, sank_m, beside_m = library.create(way, 0, bend_deg, TUNING, flight_weather=weather), 0., 0.
    try:
        for _ in range(40000):
            seen = flight.advance(.02)
            if int(seen[14]) in (2, 3):
                sank_m, beside_m = max(sank_m, HEIGHT_M+seen[3]), max(beside_m, beside(way, seen[1], seen[2]))
            if seen[16]:
                break
        assert seen[16], 'it did not arrive'
        assert sank_m < 15 and beside_m < 150, (sank_m, beside_m)
    finally:
        flight.close()
