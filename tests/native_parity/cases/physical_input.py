"""platform/server/web_dashboard/domains/uam/input/physical_input.py: the picture of externally flown aircraft, step after step.

A case is a stream of packets with the moments of the World between them, what the forecast is given at some of them, and the
tracks behind the aircraft. Fetching, statuses and settings are not here: they stay Python.
"""
import importlib.util
from pathlib import Path

_spec = importlib.util.spec_from_file_location('physical_input_packets', Path(__file__).with_name('uam_sensor_records.py'))
stream = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(stream)


def cases(rng, count):
    while True:
        names, events = [f'UAM{index:04d}' for index in range(rng.choice((1, 1, 2, 4)))], []
        fleet = stream.Sender(rng, names, chance=.95, profile=rng.choice((None, None, stream.motion.KNOWN_BIAS)))
        offset, pace = rng.choice((0., 0., .4, rng.uniform(-2, 2))), rng.choice((.1, .2, .2, .5, 1.))
        settings = {name: value for name, value in (stream.motion.settings_of(rng) or {}).items()}
        for _ in range(rng.choice((6, 25, 60))):
            for name in names:
                pick = rng.random()
                if pick < .02:
                    fleet.missions[name] += 1
                    fleet.take_off(name)
                elif pick < .05:
                    fleet.aircraft[name].latitude += rng.choice((3., 80., 2000.))/111320
                if rng.random() < .9:
                    events.append(('packet', fleet.packet(name, pace/len(names)), offset))
                else:
                    fleet.at += pace/len(names)
            if rng.random() < .01:
                fleet.restart()
            if rng.random() < .02:
                events.append(('settings', stream.motion.settings_of(rng) or {}))
            for _ in range(rng.choice((1, 1, 2))):
                events.append(('step', fleet.at + offset + rng.choice((0., .1, .1, rng.uniform(0, .5), 2.5 if rng.random() < .1 else .2)),
                               rng.choice(('all', 'all', 'all', 'all', 'all', 'none' if rng.random() < .1 else 'reversed'))))
            if rng.random() < .15:
                events.append(('track', rng.choice(names)))
            if rng.random() < .15:
                events.append(('capture', rng.randrange(4)))
        yield names, settings, events


def run(case):
    from server.web_dashboard.domains.uam.input.physical_input import PhysicalInput
    names, settings, events = case
    answers, entities, feed = [], (), PhysicalInput('http://localhost:1', lambda: True, lambda: False, {})
    answers.append(feed.entities(0., ()))  # not receiving yet
    feed.active = True
    try:
        feed.configure_alignment(settings)
    except ValueError as error:
        answers.append(str(error))
    for kind, *given in events:
        if kind == 'packet':
            packet, offset = given
            feed.records.register(packet, packet['sent_time'] + offset + .05, clock_offset_s=offset, clock_uncertainty_s=.01, unordered=True)
        elif kind == 'settings':
            try:
                feed.configure_alignment(*given)
            except ValueError as error:
                answers.append(str(error))
        elif kind == 'step':
            target, order = given
            previous = {'all': entities, 'reversed': entities[::-1], 'none': ()}[order]
            entities = feed.entities(target, previous)
            answers.append(entities)
            for entity in entities:  # the sample the forecast would start from
                record = feed.records.read(entity.entity_id)
                flight = record['packet']['process_id'], record['packet']['mission_id'], record['continuity']
                answers.append(feed.history.latest(entity.entity_id, flight))
        elif kind == 'track':
            answers.append(feed.track('physical:' + given[0]))
        elif entities:
            captured = feed.capture(entities[given[0] % len(entities)])
            answers.append(captured)
    return answers, [feed.track('physical:' + name) for name in names], feed.track('physical:nobody'), feed.records.counters()
