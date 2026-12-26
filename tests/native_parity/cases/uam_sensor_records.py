"""data/ingestion/uam_sensor_records.py: which packets are kept, which reading of every sensor counts, and the last 40 seconds."""
import importlib.util
from pathlib import Path

_spec = importlib.util.spec_from_file_location('uam_sensor_records_packets', Path(__file__).with_name('sensor_fusion.py'))
fusion = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fusion)
motion = fusion.motion


class Sender:
    """An external fleet: its aircraft fly and report, one packet after another."""

    def __init__(self, rng, names, at=None, **how):
        self.rng, self.at, self.process, self.sequence = rng, motion.epoch(rng) if at is None else at, 'p1', 0
        self.started, self.names, self.how = self.at - 50, names, how
        self.own, self.missions, self.aircraft = dict.fromkeys(names, 0), dict.fromkeys(names, 1), {}
        for name in names:
            self.take_off(name)

    def take_off(self, name):
        rng = self.rng
        still = self.how.get('parked', rng.random() < .3)
        given = dict(speed=0., climb=0., turn=0., grounded=True, phase='parked') if still else dict(phase=rng.choice(('cruise', 'hold', 'climb')))
        self.aircraft[name] = motion.Aircraft(rng, self.at, noise=rng.choice((0., .3, 1.)), profile=self.how.get('profile'), **given)

    def restart(self):
        self.process, self.sequence, self.started = f'p{self.rng.randrange(2, 9)}', 0, self.rng.choice((self.at, self.at, self.at - 60., self.started))
        for name in self.names:
            self.own[name] = 0
            self.take_off(name)

    def packet(self, name, seconds):
        rng, aircraft = self.rng, self.aircraft[name]
        self.at += seconds
        aircraft.fly(self.at - aircraft.at)
        self.sequence += 1
        self.own[name] += 1
        sensors = motion.some(rng, aircraft.everything(), self.how.get('chance', .85))
        for sensor in sensors.values():
            if rng.random() < .05:
                sensor.update(rng.choice(({'sample_time': self.at - rng.uniform(0, 3)}, {'sequence': 1}, {'sequence': float(sensor['sequence'])})))
        packet = {'schema_version': 1, 'message_type': 'aerodt.uam.sensor_packet', 'provenance': 'physical_emulation', 'process_id': self.process,
                  'source_started_at': self.started, 'aircraft_id': name, 'sequence': self.sequence, 'mission_id': f'flight{self.missions[name]}',
                  'mission_started_at': self.started, 'sent_time': self.at, 'sensors': sensors,
                  'intent': dict(fusion.intent(rng, aircraft.phase) if rng.random() < .8 else {'phase': aircraft.phase, 'target_index': 0, 'waypoints': []})}
        if self.how.get('own', True):
            packet['aircraft_sequence'] = self.own[name]
        if rng.random() < .9:
            packet['samples'] = [dict(sensor) for sensor in sensors.values()] * rng.choice((1, 1, 3))
        if rng.random() < .5:
            packet.update(rng.choice(({'route': ['VP1', 'VP2']}, {'flight_id': 'F1', 'report_hz': 5}, {'published_time': self.at}, {'flight_elapsed_s': self.at - self.started})))
        fusion.dress(rng, packet, sensors, checked=True)
        return packet


def cases(rng, count):
    while True:
        names, calls = [f'UAM{index:04d}' for index in range(rng.choice((1, 2, 2, 5)))], []
        if rng.random() < .04:  # more than are kept
            names = [f'UAM{index:04d}' for index in range(170)]
        fleet, unordered = Sender(rng, names, own=rng.random() < .8), rng.random() < .5
        clock = dict(clock_offset_s=rng.choice((0., 0, .5, rng.uniform(-3, 3))), clock_uncertainty_s=rng.choice((0, .01))) if rng.random() < .8 else {}
        pace, kept = rng.choice((.05, .2, 1., 3.)), []
        for index in range(len(names) + rng.choice((3, 12, 40))):
            name = names[index] if len(names) > 5 and index < len(names) else rng.choice(names)
            pick = rng.random()
            if pick < (.02 if len(names) < 9 else .001):
                fleet.restart()
            elif pick < .06:
                fleet.missions[name] += 1
                fleet.take_off(name)
            elif pick < .1:
                fleet.sequence += rng.randrange(1, 5)
                fleet.own[name] += rng.randrange(1, 3)
            packet = fleet.packet(name, pace * rng.choice((1, 1, 1, rng.random())) if rng.random() < .97 else rng.choice((40., 41., 39., 0.)) if index != 1 else 40.)
            kept.append(packet)
            if rng.random() < .1:
                packet = rng.choice(kept[-6:])  # again, or late
            if rng.random() < .04:
                packet = dict(packet, sent_time=packet['sent_time'] - rng.choice((5., .1)), sequence=packet['sequence'] + rng.choice((0, 50)))
            calls.append(('register', packet, packet['sent_time'] + .1, dict(clock, unordered=unordered if rng.random() < .97 else not unordered)))
            if rng.random() < .15:
                calls.append(rng.choice((('read', None), ('read', 'physical:' + name), ('past', 'physical:' + name), ('read', 'nobody'), ('past', 'nobody'),
                                         ('coalesced', rng.randrange(4), rng.randrange(4)), ('rejected',))))
            if rng.random() < .01 and len(names) < 9:
                calls.append(('clear',))
        yield names, calls
        if rng.random() < .01:  # more records of one aircraft than are kept, within 40 seconds
            fleet = Sender(rng, ['UAM0000'], parked=True)
            yield ['UAM0000'], [('register', dict(fleet.packet('UAM0000', .09), samples=[]), fleet.at, {}) for _ in range(404)]


def run(case):
    from data.ingestion.uam_sensor_records import UamSensorRecords
    names, calls = case
    records, answers = UamSensorRecords(), []
    state = lambda: (records.latest_observation_time(), records.process, records.started, records.sequence, records.generation, records.missing)
    answers.append((state(), records.counters(), records.read()))
    for name, *given in calls:
        if name == 'register':
            packet, received, how = given
            try:
                answers.append(records.register(packet, received, **how))
            except KeyError as error:
                answers.append(error.args)
            answers.append(state())
        elif name == 'coalesced':
            records.account_coalesced(*given)
        elif name == 'rejected':
            records.rejected += 1
        elif name == 'read' and given[0] is None:
            answers.append(records.read())
        else:
            answers += [getattr(records, name)(*given), state()]
        answers.append(records.counters())
    return answers, records.read(), [records.past('physical:' + name) for name in names[:5]], [len(records.past('physical:' + name)) for name in names]
