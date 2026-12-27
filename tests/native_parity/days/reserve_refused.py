"""As reserve_battery, with pilots who refuse the first change of their pad, and a day that is put back to its beginning."""
from day import day_file
import reserve_day

battery = day_file('reserve_battery')
SCHEDULE, PHYSICAL, MINUTES = battery.SCHEDULE, battery.PHYSICAL, 45
RESET_S = 1440.
MUST_HAPPEN = ('arrival_priority:priority', 'arrival_reassigned:True', 'refused')
refused, last = {}, [0.]


def given(arguments):
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots

    class Doubtful(ScenarioPilots):
        def replace_arrival(self, aircraft_id, route):
            refused[aircraft_id] = refused.get(aircraft_id, 0)+1
            return refused[aircraft_id] > 1 and super().replace_arrival(aircraft_id, route)

    refused.clear()
    last[0] = 0.
    arguments = battery.given(arguments)
    arguments['pilots'].__class__ = Doubtful
    return arguments


def act(engine, now, note):
    if now < last[0]:  # the day has begun again
        battery.shut.clear(), battery.drained.clear()
    last[0] = now
    battery.act(engine, now, note)


def seen(engine):
    yield from reserve_day.seen(engine)
    yield from ('refused' for _ in refused)
