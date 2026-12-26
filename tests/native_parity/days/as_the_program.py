"""Everything the program hands to the engine and the delivered days leave out, together on a small fleet.

Pilots with the pilot's part of the policy, an operating profile somebody changed, buildings, terrain read in blocks, batteries that
are not full, a listener while the day is set out, provisional names, and the weather that the session binds before the first tick.
"""
import math
from pathlib import Path

SCHEDULE = 'real'
PHYSICAL = True
MINUTES = 20
FLEET = 24
WEATHER = {'version': 1, 'temperature_c': 4., 'pressure_hpa': 1009., 'wind_north_mps': 3., 'wind_east_mps': -4.,
           'rain_mm_h': 2., 'snow_water_mm_h': 0.}
heard, bound = [], [False]


class Hills:
    """Stands in for the terrain package, which is not in the repository: the same two questions."""

    def sample(self, longitude, latitude):
        return 30.+18.*math.sin(longitude*431.)*math.cos(latitude*389.), 1.

    def sample_many(self, longitudes, latitudes):
        import numpy as np
        heights = [self.sample(float(x), float(y))[0] for x, y in zip(longitudes, latitudes)]
        return np.array(heights), np.ones(len(heights))


def given(arguments):
    from engine.simulation import decision_policy
    from models import uam_operating_profile
    from models.operations_buildings import OperationsBuildings
    from server.web_dashboard.resource_budget import resource_budgets
    from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    schedule = arguments['schedule']
    first = sorted(schedule['aircraft'], key=lambda row: (row['first_off_block_s'], row['aircraft_id']))[:FLEET]
    names = [row['aircraft_id'] for row in first]
    policy = decision_policy.defaults()
    heard.clear()
    bound[0] = False
    arguments.update(
        schedule=dict(schedule, aircraft=[row for row in schedule['aircraft'] if row['aircraft_id'] in names],
                      flights=[row for row in schedule['flights'] if row['aircraft_id'] in names]),
        policy=policy, profile=uam_operating_profile.validate({'cruise_kt': 120., 'taxi_out_kt': 3.}),
        pilots=ScenarioPilots.for_operating_day(arguments['pilots'].library, resource_budgets({}), policy['pilot']),
        obstacles=OperationsBuildings(Path('data/simulation/operations_buildings.zip').resolve(), arguments['vertiports']),
        elevation=OperationsElevation(Hills()), provisional_names=('지점 20',),
        initial_soc={name: (70., 85., 100.)[place % 3] for place, name in enumerate(names)},
        on_prepare=lambda *told: heard.append(told))
    return arguments


def act(engine, now, note):
    if not bound[0]:
        bound[0] = True
        engine.pilots.set_departure_weather(dict(WEATHER), [aircraft.asset_id for aircraft in engine.aircraft.values()])
        note('heard while the day was set out', list(heard))
        note('names nobody has', engine.track('nobody'), engine.flight_detail('nobody'))
