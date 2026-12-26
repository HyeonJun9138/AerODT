"""Flight models that break down and a taxi clearance that is taken back inside the braking distance.

The seats are Python objects around the program's own ones, so this day also flies the adapters for Python seats.
"""
from dataclasses import replace

SCHEDULE = 'real'
PHYSICAL = True
MINUTES = 18
FLEET = 24
WHEN_S = {'cruise': 420., 'landing': 600.}   # from then on the first aircraft in that phase breaks down
broken, refused, taken_back = set(), set(), set()


class Stopped:
    def done(self):
        return True

    def result(self, timeout=None):
        raise RuntimeError('flight model stopped')


class Pilots:
    def __init__(self, seat):
        self.seat = seat

    def __getattr__(self, name):
        return getattr(self.seat, name)

    def start(self, aircraft_id, route, heading):
        if aircraft_id in refused:
            raise ValueError('no flight model for this route')
        return self.seat.start(aircraft_id, route, heading)

    def submit_many(self, requests):
        requests = list(requests)
        flown = iter(self.seat.submit_many([request for request in requests if request[0] not in broken]))
        return [Stopped() if request[0] in broken else next(flown) for request in requests]


class Ground:
    def __init__(self, seat):
        self.seat = seat

    def __getattr__(self, name):
        return getattr(self.seat, name)

    def authorize(self, requests, observations, now_s):
        answers = self.seat.authorize(requests, observations, now_s)
        for request in requests:
            if request.aircraft_id in taken_back and request.speed_mps > 1.:
                answers = dict(answers, **{request.aircraft_id: replace(answers[request.aircraft_id], stop_distance_m=.5*request.distance_m)})
        return answers


def given(arguments):
    schedule = arguments['schedule']
    first = sorted(schedule['aircraft'], key=lambda row: (row['first_off_block_s'], row['aircraft_id']))[:FLEET]
    names = [row['aircraft_id'] for row in first]
    arguments['schedule'] = dict(schedule, aircraft=[row for row in schedule['aircraft'] if row['aircraft_id'] in names],
                                 flights=[row for row in schedule['flights'] if row['aircraft_id'] in names])
    broken.clear(), refused.clear(), taken_back.clear()
    refused.add(names[4])
    taken_back.add(names[7])
    arguments.update(pilots=Pilots(arguments['pilots']), ground_control=Ground(arguments['ground_control']))
    return arguments


def act(engine, now, note):
    for phase, when in WHEN_S.items():
        if len(broken) < 2 and now-engine.opens_s >= when and not any(engine.aircraft[name].phase == phase for name in broken):
            for name, aircraft in engine.aircraft.items():
                if aircraft.phase == phase and aircraft.pilot_active and name not in broken:
                    broken.add(name)
                    note('breaks down', name, phase)
                    break
