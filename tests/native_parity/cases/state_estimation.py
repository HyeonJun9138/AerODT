"""engine/live_twin/domains/aircraft/state_estimation.py: the rows of a provider as checked observations."""
from collections import OrderedDict
import math
from types import MappingProxyType, SimpleNamespace

RANGES = {'latitude': (-90, 90), 'longitude': (-180, 180), 'altitude_m': (-1000, 50000), 'speed_mps': (0, 300), 'track_deg': (0, 360),
          'vertical_rate_mps': (-20, 20), 'observed_at': (0, 2e9)}
COLUMNS = {'longitude': 5, 'latitude': 6, 'altitude_m': 13, 'speed_mps': 9, 'track_deg': 10, 'vertical_rate_mps': 11, 'observed_at': 3}
STRANGE = (None, '', 'x', '12.5', ' 7 ', '1_0', 'nan', 'inf', math.nan, math.inf, -math.inf, True, False, [1.], {}, b'3', 10**30, '1e999', '-0')
NAMES = ('KAL123', ' KAL 1 ', '', '  ', None, 0, 5, 1.5, True, [], ['a'], 'x' * 120, 'x' * 121, '대' * 130, '\u3000대한\u2003', '\x1fA\x85', 'a\x00b', 'half \ud800')


def number(rng, name):
    low, high = RANGES[name]
    if rng.random() < .02:
        return rng.choice((low, high, low - .5, high + .5, high + 1, math.nextafter(low, -math.inf), math.nextafter(high, math.inf)))
    if rng.random() < .93:
        return rng.choice((rng.uniform(low, high), rng.uniform(low, high), float(low), high, int(rng.uniform(low, high))))
    return rng.choice(STRANGE)


def cases(rng, count):
    while True:
        style, rows = rng.choice(('aircraft_v1', 'aircraft_v1', 'opensky_states', 'opensky_states', 'opensky_states', 'celestrak_gp', 'Aircraft_v1')), []
        for _ in range(rng.randrange(0, 9)):
            values = {name: number(rng, name) for name in RANGES}
            identity = rng.choice(('71be1a', '71c0%d' % rng.randrange(9), rng.choice(NAMES), 'i' * 100, 'i' * 101, ' ' + '가' * 100 + ' '))
            name = rng.choice(NAMES)
            if style == 'opensky_states':
                row = [identity, name, 'Korea', *[None] * 14]
                for key, column in COLUMNS.items():
                    row[column] = values[key]
                row[7] = 9000.
                rows.append(rng.choice((list, list, list, tuple))(row[:17 if rng.random() < .93 else rng.choice((14, 13, 1, 0))]))
            else:
                row = dict(values, id=identity, name=name, other=1)
                if rng.random() < .1:
                    del row[rng.choice(list(row))]
                rows.append(rng.choice((dict, dict, dict, OrderedDict))(row))
            if rng.random() < .04:
                rows.append(rng.choice((None, 'row', 5, {}, [], ())))
        payload = rng.choice((list, list, tuple))(rows)
        if rng.random() < .04:
            payload = rng.choice((None, 'abc', 5, {}, {'id': 1}))
        proxy = rng.random() < .1
        if style == 'opensky_states' and rng.random() < .96:
            payload = rng.choice(({'states': payload, 'time': 5},) * 9 + ({'time': 5},))
        yield style, payload, proxy
        if rng.random() < .01:  # a number too large to be one is an error, not a row left out
            yield 'aircraft_v1', [dict.fromkeys(RANGES, 10**400)], False


def run(case):
    from engine.live_twin.domains.aircraft.state_estimation import aircraft_observations
    style, payload, proxy = case
    if proxy and type(payload) is dict:
        payload = MappingProxyType(payload)
    elif proxy and isinstance(payload, list):
        payload = [MappingProxyType(row) if type(row) is dict else row for row in payload]
    return list(aircraft_observations(SimpleNamespace(format=style, payload=payload)))
