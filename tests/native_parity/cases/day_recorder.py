"""The recorder of a day: every byte of the files, what it counts, and what it does with what cannot be written."""
import json
import logging
import math
from pathlib import Path
import shutil
import tempfile

STRICT_NUMBERS = True

NEEDED = ('aircraft_id', 'phase', 'latitude_deg', 'longitude_deg', 'altitude_m', 'heading_deg', 'speed_mps', 'holding')


def cases(rng, count):
    whole = {'aircraft_id': 'A1', 'flight_id': 'F1', 'phase': 'cruise', 'latitude_deg': 37, 'longitude_deg': 127, 'altitude_m': 300,
             'heading_deg': 90, 'speed_mps': 50, 'holding': False}
    for name in NEEDED:  # the row in the middle is the bad one
        for bad in ({key: item for key, item in whole.items() if key != name}, {**whole, name: None}):
            if name in ('aircraft_id', 'phase', 'holding') and name in bad:
                continue  # None is written there as null; the day never says it
            yield [('track', 1.0, [whole, {**bad, 'flight_id': 'F2'}, {**whole, 'flight_id': 'F3'}]), ('track', 2.0, [whole])]
            if name != 'phase':  # an aircraft has a phase; one without has an empty one now, not null
                yield [('track', 1.0, [whole, {**bad, 'flight_id': None}, {**whole, 'aircraft_id': 'A3', 'airborne': True}])]
    for bad in ({1, 2}, object, b'x', 1j):
        yield [('event', {'kind': 'x', 'value': bad}), ('diagnostic', {'value': bad}), ('event', {'kind': 'y'}), ('diagnostic', {})]
    yield [('track', 1.0, [{'aircraft_id': 'A1'}])]
    yield []
    yield [('close',), ('close',)]
    while True:
        yield [piece(rng, at) for at in range(rng.randrange(1, 14))]


def number(rng, low, high):
    pick = rng.random()
    if pick < .1:
        return rng.randrange(int(low), int(high)+1)
    if pick < .3:
        return round(rng.uniform(low, high), rng.randrange(0, 4))+rng.choice((0, .05, .005, .25))
    if pick < .31:
        return rng.choice((math.nan, math.inf, -math.inf, -0.0, 1e300))
    return rng.uniform(low, high)


def aircraft(rng, index):
    row = dict(aircraft_id=f'KP2A-{index:03d}', flight_id=rng.choice((None, '', f'F-{index}', f'잠실 {index}', '"\\')),
               phase=rng.choice(('cruise', 'taxi_out', 'landing')), latitude_deg=number(rng, 37, 38), longitude_deg=number(rng, 126, 128),
               altitude_m=number(rng, 0, 600), heading_deg=rng.choice((None, number(rng, 0, 360))), speed_mps=number(rng, 0, 70),
               holding=rng.random() < .2, airborne=rng.random() < .6, hold_seconds=rng.choice((None, 0, 0.0, 12.5, 40)))
    if rng.random() < .7:
        row['battery_pct'] = rng.choice((None, 80, number(rng, 0, 100)))
        row['energy'] = rng.choice((None, {}, {'power_kw': number(rng, 0, 900)}, {'power_kw': None, 'charge_state': 'charging'}))
    if rng.random() < .2:
        row['replay_pose'] = rng.choice((None, {}, {'tilt_deg': 42.123, 'skid_carrier': None, 'x': [1, 2.0]}))
    if rng.random() < .02:
        row.pop(rng.choice([name for name in NEEDED if name != 'phase' or row['flight_id']]))
    return row


def value(rng, depth=0):
    pick = rng.randrange(8 if depth < 3 else 6)
    return (None if pick == 0 else rng.random() < .5 if pick == 1 else rng.randrange(-10**6, 10**12) if pick == 2 else number(rng, -9, 9) if pick == 3
            else rng.choice(('', '도착', 'a"\n\t', '\u2028', '🛰')) if pick < 6 else [value(rng, depth+1) for _ in range(rng.randrange(4))] if pick == 6
            else {rng.choice('abcdef가'): value(rng, depth+1) for _ in range(rng.randrange(4))})


def piece(rng, at):
    pick = rng.random()
    if pick < .5:
        return 'track', at*rng.choice((1.0, 1.0, .25)) + rng.choice((0, .04999, .05)), [aircraft(rng, index) for index in range(rng.randrange(7))]
    if pick < .75:
        return 'event', dict(kind=rng.choice(('touchdown', 'off_block')), flight_id=rng.choice((None, f'F-{rng.randrange(7)}')),
                             aircraft_id=f'KP2A-{rng.randrange(7):03d}', time_s=number(rng, 0, 100), hold_s=rng.choice((None, 3, 14.5)), more=value(rng))
    if pick < .95:
        return 'diagnostic', dict(diagnostic_sequence=at, payload=value(rng), pair=(1, 2.0))
    return rng.choice((('wait',), ('close',)))


def run(work):
    from solutions.aam.integrated_operations.mission.scenario_session import ScenarioRecorder
    logging.disable(logging.CRITICAL)
    folder = Path(tempfile.mkdtemp(prefix='recorder_'))
    answers, distances = [], []
    try:
        recorder = ScenarioRecorder(folder, '하루', workspace=folder, policy={'psu': {'terminal_horizontal_m': 30}},
                                    virtual_date='2026-12-25', series_id='s', day_index=2)
        recorder.flight_weather = None
        for name, *given in [*work, ('close',)]:
            try:
                {'wait': recorder._wait, 'close': recorder.close}.get(name, lambda *row, _name=name: getattr(recorder, _name)(*row))(*given)
            except (KeyError, TypeError) as error:
                answers.append((type(error).__name__, str(error)))
            answers.append((recorder.rows, recorder.events))
            if name == 'close' and recorder._proximity is not None:
                distances.append(json.loads((recorder._proximity.directory / 'proximity.json').read_text(encoding='utf-8')))
        manifest = recorder.manifest()
        manifest.pop('proximity')
        return (answers, manifest, {path.name: path.read_bytes() for path in sorted(recorder.directory.glob('*'))},
                [{key: item for key, item in one.items() if 'recorded' not in key and 'generated' not in key} for one in distances])
    finally:
        logging.disable(logging.NOTSET)
        shutil.rmtree(folder, ignore_errors=True)


COMPARE_INPUTS = False
