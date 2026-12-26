"""engine/live_twin/domains/uam/sensor_alignment.py: received sensors to one navigation state, update after update.

A case is one aircraft as the receiver sees it: the packets that arrived, and the moments the World asked for a state.
Each answer is the `previous` of the next call, as in the World.
"""
import math

KNOWN_BIAS = 'known_bias_v1'


def cases(rng, count):
    kinds = (cruise, cruise, cruise, parked, parked, parked, demo, long_gaps, moved_on, on_the_limits, on_the_limits, clock_set, spoiled,
             rewritten, whole_numbers, near_the_gate, quick_turns, not_checked)
    while True:
        yield rng.choice(kinds)(rng)


def number(rng, low, high):
    """A setting as people write it: 2, 2.0 or 2.37."""
    value = rng.uniform(low, high)
    return rng.choice((value, float(round(value)), max(math.ceil(low), round(value))))


def settings_of(rng):
    if rng.random() < .35:
        return rng.choice((None, {}, None))
    wanted = {}
    if rng.random() < .3:
        wanted['enabled'] = rng.random() < .4
    for key, low, high in (('coast_seconds', 0, 5), ('gate_sigma', 3, 8), ('attitude_seconds', .02, .5), ('max_sigma_m', 3, 100),
                           ('max_alignment_skew_s', .05, 1)):
        if rng.random() < .35:
            wanted[key] = number(rng, low, high) if high > 1 else rng.uniform(low, high)
    return wanted


class Aircraft:
    """Its real motion, its sensors, and what the receiver holds of them."""

    def __init__(self, rng, at, **motion):
        self.rng, self.at, self.start = rng, at, at
        self.latitude, self.longitude, self.altitude = 37.5 + rng.uniform(-.2, .2), 127. + rng.uniform(-.4, .4), rng.uniform(20, 600)
        if rng.random() < .1:  # wherever the receiver accepts a position
            self.latitude, self.longitude = rng.choice((0., 89., -89., rng.uniform(-89, 89))), rng.choice((0., 180., -180., rng.uniform(-180, 180)))
            self.altitude = rng.choice((-1000., 0., 30000., rng.uniform(-1000, 30000)))
        self.heading, self.pitch, self.roll = rng.uniform(0, 360), 0., 0.
        self.speed, self.climb, self.turn = rng.uniform(0, 60), rng.uniform(-3, 3), rng.uniform(-6, 6)
        self.noise = rng.choice((0., .3, 1., 3.))
        self.phase, self.grounded, self.profile = 'cruise', False, None
        self.sequence, self.held = 0, {}
        self.monotonic = rng.choice((None, 0, rng.uniform(0, 5000)))
        self.rate = 1.
        self.__dict__.update(motion)

    def fly(self, seconds):
        self.at += seconds
        if self.monotonic is not None:
            self.monotonic += seconds*self.rate
        moved = seconds*self.rate
        self.heading = (self.heading + self.turn*moved) % 360
        north, east = self.velocity()[:2]
        self.latitude += north*moved/111320
        self.longitude += east*moved/(111320*math.cos(math.radians(self.latitude)))
        self.altitude += self.climb*moved

    def velocity(self):
        angle = math.radians(self.heading)
        return [math.cos(angle)*self.speed, math.sin(angle)*self.speed, -self.climb]

    def item(self, name, values, uncertainty, **time):
        self.sequence += 1
        item = {'sensor_id': name, 'sequence': self.sequence, 'sample_time': self.at, 'quality': 'valid', 'values': values,
                'uncertainty': uncertainty, 'nominal_hz': 5}
        if self.monotonic is not None:
            item['sample_monotonic_s'] = self.monotonic
        if self.profile:
            item['calibration_profile'] = self.profile
        item.update(time)
        return item

    def gnss(self, **time):
        gauss, noise = self.rng.gauss, self.noise
        variance = max(.25, noise**2) if self.rng.random() < .97 else self.rng.choice((1e-6, 1e6))
        return self.item('gnss', {
            'latitude_deg': self.latitude + gauss(0, noise)/111320, 'longitude_deg': self.longitude + gauss(0, noise)/88000,
            'altitude_ellipsoid_m': self.altitude + gauss(0, noise), 'velocity_ned_mps': [v + gauss(0, .1) for v in self.velocity()],
            'fix_type': 3, 'satellites': 18}, {
            'position_variance_ned_m2': [variance, variance, variance*self.rng.choice((1, 2.5, 5))],
            'velocity_variance_m2ps2': self.rng.choice(([.0144]*3, [.04, .04, .0004], [.0144]*3, [.04, .04, .0004], [1e-6]*3, [1e6]*3))}, **time)

    def ahrs(self, **time):
        gauss = self.rng.gauss
        return self.item('ahrs', {'heading_deg': (self.heading + gauss(0, .25)) % 360, 'pitch_deg': self.pitch + gauss(0, .25),
                                  'roll_deg': self.roll + gauss(0, .25)}, {'attitude_variance_deg2': [.0625]*3}, **time)

    def barometer(self, **time):
        return self.item('barometer', {'altitude_ellipsoid_m': self.altitude + self.rng.gauss(0, 1), 'pressure_pa': 99000.},
                         {'altitude_variance_m2': 1.}, **time)

    def imu(self, **time):
        return self.item('imu', {'specific_force_mps2': [0., 0., -9.8], 'angular_rate_radps': [self.rng.gauss(0, .0014) for _ in range(3)]},
                         {'accel_variance_m2ps4': [.0016]*3, 'gyro_variance_rad2ps2': [2e-6]*3}, **time)

    def vehicle(self, **time):
        return self.item('vehicle', {'flight_phase': self.phase, 'tilt_deg': 80., 'rotor_radps': 230., 'grounded': self.grounded}, {}, **time)

    def record(self, sensors, offset=None, uncertainty=None, aligned=True, **packet):
        """What the receiver keeps when a packet with these sensors arrives: every sensor it has not heard of since stays."""
        self.held = dict(self.held, **sensors)
        result = {'packet': dict({'process_id': 'p1', 'aircraft_id': 'UAM0001', 'mission_id': 'flight1',
                                  'sensors': sensors if aligned else dict(self.held), 'samples': [],
                                  'intent': {'phase': self.phase, 'target_index': 0, 'waypoints': [], 'policy': {}}}, **packet),
                  'received_time': self.at + .1, 'continuity': 100000}
        if aligned:
            result['aligned_sensors'] = self.held
        if offset is not None:
            result['clock_offset_s'] = offset
        if uncertainty is not None:
            result['clock_uncertainty_s'] = uncertainty
        return result

    def everything(self):
        return {'gnss': self.gnss(), 'ahrs': self.ahrs(), 'barometer': self.barometer(), 'imu': self.imu(), 'vehicle': self.vehicle()}


def epoch(rng):
    return rng.choice((1000., 1.7981e9 + rng.uniform(0, 1e6)))


def clock(rng):
    return rng.choice((None, None, 0, 0., .01, rng.uniform(-4, 4))), rng.choice((None, 0, .01, rng.uniform(0, .4), -.1))


def some(rng, sensors, chance=.9):
    return {name: item for name, item in sensors.items() if rng.random() < chance}


def cruise(rng):
    aircraft = Aircraft(rng, epoch(rng), phase=rng.choice(('cruise', 'hold', 'climb', 'gate_out', None)))
    offset, uncertainty = clock(rng)
    settings, extra = settings_of(rng), rng.choice(({}, {'report_hz': 10}, {'report_hz': rng.choice((1, 1.6, 2, .2, 5, 0))}))
    steps, record = [], None
    for _ in range(rng.randrange(3, 14)):
        aircraft.fly(rng.choice((.1, .2, .2, .2, 1., rng.uniform(.05, 3.))))
        if record is None or rng.random() < .8:
            sensors = some(rng, aircraft.everything())
            trouble = rng.random()
            if trouble < .06 and 'gnss' in sensors:
                sensors['gnss']['values']['latitude_deg'] += rng.choice((.0009, .005, -.002, rng.uniform(-15, 15)/111320))
            elif trouble < .1 and 'gnss' in sensors:
                sensors['gnss']['values']['velocity_ned_mps'] = rng.choice(([80., 0., 0.], [130., 0., 0.], [2000., 0., 0.],
                                                                           [v + rng.uniform(-6, 6) for v in aircraft.velocity()]))
            elif trouble < .16 and 'ahrs' in sensors:
                sensors['ahrs']['values']['heading_deg'] = rng.uniform(-720, 720)
            elif trouble < .24 and 'barometer' in sensors:
                sensors['barometer'].update(sample_time=aircraft.at + rng.uniform(-1.2, .3))
                sensors['barometer']['values']['altitude_ellipsoid_m'] += rng.choice((0., 14.9, 60., rng.uniform(10, 40)))
            elif trouble < .28 and 'ahrs' in sensors:
                sensors['ahrs']['sample_time'] -= rng.uniform(0, 3)
            elif trouble < .31:
                offset = rng.choice((offset, rng.uniform(-4, 4), 0))
            elif trouble < .34 and 'vehicle' in sensors:
                aircraft.phase = rng.choice(('parked', 'cruise', 'hold', 'landing', None, 'hold\ud800'))
                if rng.random() < .3:
                    del sensors['vehicle']['values']['flight_phase']
            elif trouble < .36:
                settings = settings_of(rng)
            elif trouble < .4 and 'ahrs' in sensors:
                sensors['ahrs']['uncertainty'] = unreadable(rng)
            record = aircraft.record(sensors, offset, uncertainty, rng.random() < .9, **extra)
            if .4 < trouble < .42:
                record['packet']['intent']['phase'] = rng.choice((3, 2.5, True, None, '\ud800'))
        steps.append((record, aircraft.at + (offset or 0) + rng.choice((0., .05, .1, rng.uniform(-.1, .5), rng.uniform(0, 4))), settings))
    return steps


def unreadable(rng):
    """What the receiver does not check, and the filter only looks at once a stop is held."""
    return rng.choice((None, {'attitude_variance_deg2': [10**400]*3}, unchecked(rng), unchecked(rng), unchecked(rng)))


def unchecked(rng):
    return {'attitude_variance_deg2': rng.choice((None, .25, 'low', '', {}, (.1,), [.1, .1], [.1, .1, .1, None], [None]*3, [.1, 'x', .1], [4., 4., None],
                                                 [True, .1, False], [math.nan]*3, [math.inf]*3, [1, 0, 0]))}


def parked(rng):
    """On the deck: small noise, slow reports, late packets, and what makes the filter let go of the stop."""
    aircraft = Aircraft(rng, epoch(rng), speed=0., climb=0., turn=0., noise=rng.choice((.3, 1.)), grounded=True,
                        phase=rng.choice(('parked', 'parked', 'charge', 'gate_out', 'gate_in')))
    offset, uncertainty = clock(rng)
    settings = rng.choice((None, None, None, {'enabled': False}, settings_of(rng)))
    deck = {'vertiport_id': 'VP001', 'altitude_m': aircraft.altitude + rng.choice((0., 0., rng.uniform(-10, 10)))}
    waiting = rng.choice(({'ground_waiting': True}, {'ground_waiting': True}, {'ground_waiting': False}, {}, None))
    steps, record, late = [], None, rng.choice((0., .3, 2.4, 3.1, 6.5))
    for index in range(rng.randrange(4, 14)):
        aircraft.fly(rng.choice((1., 1., 1., .5, .2, rng.uniform(.1, 9))))
        extra = {'report_hz': 1}
        if rng.random() < .95:
            extra['surface_reference'] = deck
        if waiting is not None or rng.random() < .5:
            extra['operations'] = waiting
        if record is None or rng.random() < .85:
            sensors = some(rng, aircraft.everything(), .97)
            if 'gnss' in sensors:
                sensors['gnss']['values']['velocity_ned_mps'] = [rng.gauss(0, .08) for _ in range(3)]
            trouble = rng.random() if index > 2 else 1.
            if trouble < .08:
                aircraft.latitude += rng.choice((2., 5., 60.))/111320
            elif trouble < .14 and 'gnss' in sensors:
                sensors['gnss']['values']['latitude_deg'] += 90/111320
            elif trouble < .2 and 'gnss' in sensors:
                sensors['gnss']['values']['velocity_ned_mps'] = [rng.choice((.5, .7, 3., 25.)), 0., 0.]
            elif trouble < .26:
                aircraft.heading = (aircraft.heading + rng.choice((1.5, 20., 170.))) % 360
            elif trouble < .3 and 'imu' in sensors:
                sensors['imu']['values']['angular_rate_radps'] = [0., 0., rng.choice((.0149, .015, .08))]
            elif trouble < .34 and 'vehicle' in sensors:
                aircraft.phase = rng.choice(('gate_out', 'takeoff', 'parked'))
                sensors['vehicle']['values'].update(flight_phase=aircraft.phase, grounded=rng.choice((True, False, 1, None)))
            elif trouble < .38:
                offset = rng.uniform(-4, 4)
            elif trouble < .42 and 'ahrs' in sensors:
                sensors['ahrs']['uncertainty'] = rng.choice(({}, {'attitude_variance_deg2': [4., 4., 4.]}, {'attitude_variance_deg2': [-1., 0., 0.]},
                                                             unchecked(rng), unchecked(rng), unchecked(rng)))
            elif trouble < .46:
                aircraft.held.pop(rng.choice(('ahrs', 'imu', 'vehicle', 'gnss')), None)
            record = aircraft.record(sensors, offset, uncertainty, True, **extra)
        steps.append((record, aircraft.at + (offset or 0) + late + rng.choice((0., 0., .1, rng.uniform(0, 1))), settings))
    return steps


def demo(rng):
    """The demonstration with a known error on every sensor, and sensors of both kinds together."""
    aircraft = Aircraft(rng, epoch(rng), noise=0., profile=KNOWN_BIAS)
    offset, uncertainty = clock(rng)
    settings, steps = settings_of(rng), []
    for _ in range(rng.randrange(2, 8)):
        aircraft.fly(rng.choice((.1, .2, 1.)))
        aircraft.profile = rng.choice((KNOWN_BIAS, KNOWN_BIAS, KNOWN_BIAS, KNOWN_BIAS, None, 'unknown_v2' if rng.random() < .2 else None))
        record = aircraft.record(some(rng, aircraft.everything(), .95), offset, uncertainty, rng.random() < .8)
        if rng.random() < .1:
            record['calibration_applied'] = True
        wrong = rng.random() < (.5 if aircraft.profile == 'unknown_v2' else .02)
        steps.append((record, aircraft.at + (offset or 0) + rng.choice((0., .1, .3)), rng.choice(({'unknown': 1}, {'gate_sigma': 99})) if wrong else settings))
    return steps


def long_gaps(rng):
    """Outages, fixes that agree with each other but not with the prediction, and an emulator that runs slower than the wall clock."""
    aircraft = Aircraft(rng, epoch(rng), noise=rng.choice((0., .3, 1.)), rate=rng.choice((1., 1., .1, .02)),
                        monotonic=rng.choice((None, 100., 100., 0)))
    settings = rng.choice((None, {'coast_seconds': rng.choice((0, .5, 2, 5))}, {'max_sigma_m': 3}, settings_of(rng)))
    steps, jump = [], rng.random() < .6
    for index in range(rng.randrange(3, 13)):
        aircraft.fly(rng.choice((.2, .2, .2, .4, 2.5, 6., 40.) if index > 1 else (.2, 1.)))
        if index == 2 and jump:
            aircraft.latitude += rng.choice((.004, .01, 1.))
        if rng.random() < .05:
            aircraft.speed = rng.choice((119., 121., 300.))
        sensors = some(rng, aircraft.everything(), .97)
        if rng.random() < .1:
            aircraft.monotonic = rng.choice((None, 0., 1000., -5., True, math.nan, math.inf, '7'))
            if 'gnss' in sensors:
                sensors['gnss']['sample_monotonic_s'] = aircraft.monotonic
            if not isinstance(aircraft.monotonic, float) or not math.isfinite(aircraft.monotonic):
                aircraft.monotonic = None
        record = aircraft.record(sensors)
        for _ in range(rng.choice((1, 1, 1, 3))):
            steps.append((record, aircraft.at + rng.choice((0., .1, 1., 3., 31.) if rng.random() < .3 else (.1,)), settings))
    return steps


def moved_on(rng):
    """Suddenly somewhere else, or too fast: the new place counts after three fixes that agree with each other."""
    aircraft = Aircraft(rng, rng.choice((0., 1000.)), noise=rng.choice((0., 0., .3)), turn=0., climb=0., speed=rng.choice((0., 30.)),
                        monotonic=rng.choice((None, None, 100.)))
    settings, fast = rng.choice((None, {'coast_seconds': rng.choice((0, .5, 1, 2))})), rng.choice((0., 0., 119.9, 120., 120.5, 121., 300.))
    steps, stray = [], rng.choice((0., 0., 4., 9.))
    for index in range(rng.randrange(5, 12)):
        if index:
            aircraft.fly(rng.choice((.25, .5, .5, .5, 1., 1.5, 1.501)))
        if index == 2:
            aircraft.latitude += rng.choice((.004, .01, 1.))
            aircraft.speed = fast or aircraft.speed
        aircraft.latitude += rng.uniform(-stray, stray)/111320
        sensors = aircraft.everything()
        sensors['gnss']['values']['velocity_ned_mps'] = aircraft.velocity()
        steps.append((aircraft.record(sensors), aircraft.at + rng.choice((0., .1)), settings))
    return steps


def on_the_limits(rng):
    """Without noise and in half seconds, so that ages, gaps and turns are exactly as large as the rules just allow."""
    offset, report = rng.choice((None, 0., 0., 1.5)), rng.choice(({}, {'report_hz': 1}))
    aircraft = Aircraft(rng, rng.choice((0., 0., 1000.)), noise=0., turn=0., climb=0., altitude=200., heading=rng.choice((0., 10., 350.)),
                        speed=rng.choice((0., 0., 30., 120.)), rate=rng.choice((1., 1., 1., 2., 2.5, 2.501, 0.)),
                        monotonic=rng.choice((None, None, 100., 0.)), phase=rng.choice(('cruise', 'hold', 'landing')))
    settings = rng.choice((None, None, {'coast_seconds': rng.choice((0, .5, 2, 5))}, {'attitude_seconds': .5}, {'enabled': False},
                           {'max_sigma_m': 3}, {'max_sigma_m': 3, 'coast_seconds': 0}))
    variance = rng.choice((None, None, [9., 9., 9.], [4.5, 4.5, 1.]))
    steps, last = [], {}
    for index in range(rng.randrange(3, 11)):
        if index:
            aircraft.fly(rng.choice((.02, .03125, .25, .5, .5, .6, 1., 1.5, 2., 2.5)))
        if rng.random() < .15:
            aircraft.latitude += rng.choice((.01, 1.))
        if rng.random() < .05:
            offset = rng.choice((0., .5, -.25))
        now = aircraft.at + (offset or 0)
        target = now + rng.choice((0., 0., .5, .6, .6005, 1.5, 1.5005, 2., 2. + 1e-6, 2. + 1.0005e-6, 5., 30., 30.01))
        sensors, turn = aircraft.everything(), rng.choice((0., 0., 4.5, 5., 5.5, 37.5, 75., -75., 150., 180.))
        gnss, ahrs, barometer = sensors['gnss'], sensors['ahrs'], sensors['barometer']
        gnss['values']['velocity_ned_mps'] = aircraft.velocity()
        gnss['uncertainty']['position_variance_ned_m2'] = variance or rng.choice(([.25, .25, .25], [0., 0., 0.], [.005, .02, .0101]))
        barometer['values']['altitude_ellipsoid_m'] = 200. + rng.choice((0., 1., 15., -15.))
        barometer['uncertainty']['altitude_variance_m2'] = rng.choice((1., 0., .0101))
        ahrs['values'] = {'heading_deg': (aircraft.heading + turn) % 360, 'pitch_deg': 0., 'roll_deg': rng.choice((0., 0., turn))}
        limit = rng.random()
        if limit < .3:
            rng.choice((gnss, ahrs))['sample_time'] = rng.choice((target + .05, target + .0500001, target - 2., target - 30.)) - (offset or 0)
        elif limit < .5 and last:
            name = rng.choice(('gnss', 'ahrs'))
            sensors[name]['sample_time'] = last[name] + rng.choice((1e-6, 1.0005e-6, 9e-7))
        elif limit < .7:
            barometer['sample_time'] += rng.choice((.5, -.5, .5005))
        last = {name: sensors[name]['sample_time'] for name in ('gnss', 'ahrs')}
        steps.append((aircraft.record(some(rng, sensors, .97), offset, **report), target, settings))
    return steps


def clock_set(rng):
    """Parked, it reports another place or heading; the receiver corrects its clock before the next report comes."""
    aircraft = Aircraft(rng, epoch(rng), speed=0., climb=0., turn=0., noise=.3, grounded=True, phase=rng.choice(('parked', 'charge')))
    offset, steps = rng.choice((0., rng.uniform(-4, 4))), []
    for index in range(rng.randrange(5, 12)):
        aircraft.fly(1.)
        if index == 3 and rng.random() < .6:
            aircraft.latitude += rng.choice((3.5, 60.))/111320
        elif index == 3:
            aircraft.heading = (aircraft.heading + 20.) % 360
        sensors = aircraft.everything()
        sensors['gnss']['values']['velocity_ned_mps'] = [rng.gauss(0, .05) for _ in range(3)]
        steps.append((aircraft.record(sensors, offset), aircraft.at + offset + .1, None))
        if rng.random() < .4:
            offset += rng.choice((.5, -.5, rng.uniform(-2, 2)))
            steps.append((aircraft.record(sensors, offset), aircraft.at + offset + .2, None))
    return steps


def spoiled(rng):
    """Fields that are missing or impossible, settings nobody may choose, another aircraft or mission in between."""
    aircraft = Aircraft(rng, epoch(rng))
    steps = []
    for _ in range(rng.randrange(2, 7)):
        aircraft.fly(.2)
        sensors, settings, change = aircraft.everything(), None, rng.randrange(17)
        if change == 0:
            sensors = {}
        elif change == 1:
            sensors[rng.choice(tuple(sensors))] = {}
        elif change == 2:
            sensors['gnss'].pop(rng.choice(('sample_time', 'values', 'uncertainty')))
        elif change == 3:
            sensors['gnss']['values'].pop(rng.choice(('latitude_deg', 'longitude_deg', 'altitude_ellipsoid_m', 'velocity_ned_mps')))
        elif change == 4:
            sensors['ahrs']['values'].pop(rng.choice(('heading_deg', 'pitch_deg', 'roll_deg')))
        elif change == 5:
            settings = rng.choice(({'coast_seconds': -1}, {'gate_sigma': 9}, {'enabled': 1}, {'unknown': 1}, {'max_sigma_m': True},
                                   {'attitude_seconds': '1'}, [], [1], 'x', {'max_alignment_skew_s': math.nan}, {'coast_seconds': {1}}, {'enabled': b''},
                                   {1: 2}, {'gate_sigma': 10**400}, {'\ud800': 1}, {'coast_seconds': None}))
        elif change == 6:
            sensors['gnss']['sample_time'] += rng.choice((.04, .06, 5.))
        elif change == 7:
            sensors['gnss']['sample_time'] -= rng.choice((29., 31.))
        elif change == 8:
            sensors['barometer'].pop('values')
        record = aircraft.record(sensors, aligned=rng.random() < .7)
        if change == 9:
            record['packet']['aircraft_id'] = 'UAM0002'
        elif change == 10:
            record['continuity'] += 1
        elif change == 11:
            record.pop(rng.choice(('continuity', 'packet')))
        elif change == 12:
            record['packet'].pop(rng.choice(('sensors', 'aircraft_id', 'intent')))
        elif change == 13:
            record['packet']['intent'] = {}
        elif change == 14:
            record['packet']['surface_reference'] = rng.choice((None, {}, {'altitude_m': 200.}))
        elif change == 15:
            record['nothing_known'] = True
        steps.append((record, aircraft.at + .1, settings))
        if change in (1, 8):
            aircraft.held = aircraft.everything()
    return steps


def rewritten(rng):
    """The same settings written in another way on every call: the track goes on, under the text it began with."""
    aircraft = Aircraft(rng, epoch(rng), speed=rng.choice((0., 30.)))
    same = rng.choice(((None, {}, {'coast_seconds': 2.}, {'enabled': True, 'gate_sigma': 5.}, {'max_sigma_m': 20.}), ({'gate_sigma': 4}, {'gate_sigma': 4.}),
                       ({'coast_seconds': 0}, {'coast_seconds': 0.}, {'coast_seconds': -0.})))
    steps = []
    for _ in range(rng.randrange(3, 9)):
        aircraft.fly(rng.choice((.2, .2, 1.)))
        steps.append((aircraft.record(some(rng, aircraft.everything())), aircraft.at + rng.choice((0., .1, .3)), rng.choice(same)))
    return steps


def whole_numbers(rng):
    """Another sender may write every number of a packet without a point."""
    at, heading, offset, phase = 1000, rng.choice((0, 90, 359)), rng.choice((None, 0, 3)), rng.choice(('parked', 'cruise'))
    place, settings = {'latitude_deg': rng.choice((0, 37, -89)), 'longitude_deg': rng.choice((0, 127, 180))}, rng.choice((None, {'coast_seconds': 1}))
    steps = []
    for index in range(rng.randrange(3, 10)):
        at += rng.choice((1, 1, 1, 2, 5))
        heading = (heading + rng.choice((0, 0, 0, 1, 30))) % 360
        parts = {'gnss': (dict(place, altitude_ellipsoid_m=200 + rng.randrange(3), velocity_ned_mps=[0, 0, 0]),
                          {'position_variance_ned_m2': [1, 1, 4], 'velocity_variance_m2ps2': [1, 1, 1]}),
                 'ahrs': ({'heading_deg': heading, 'pitch_deg': 0, 'roll_deg': rng.choice((0, -1))}, {'attitude_variance_deg2': [0, 0, 0]}),
                 'barometer': ({'altitude_ellipsoid_m': 201}, {'altitude_variance_m2': rng.choice((0, 1, 9))}),
                 'imu': ({'angular_rate_radps': [0, 0, 0]}, {}), 'vehicle': ({'flight_phase': phase, 'grounded': phase == 'parked'}, {})}
        sensors = {name: {'sensor_id': name, 'sequence': index, 'sample_time': at, 'sample_monotonic_s': index, 'values': values, 'uncertainty': uncertainty}
                   for name, (values, uncertainty) in parts.items()}
        packet = {'aircraft_id': 'UAM0001', 'sensors': sensors, 'report_hz': 1, 'surface_reference': {'altitude_m': 200}}
        record = {'packet': packet, 'continuity': 1, 'clock_uncertainty_s': rng.choice((0, 1)), 'whole_numbers': True}
        if offset is not None:
            record['clock_offset_s'] = offset
        steps.append((record, at + (offset or 0) + rng.choice((0, 0, 1)), settings))
    return steps


def near_the_gate(rng):
    """A fix about as far from the prediction as the gate allows, in position or in speed."""
    phase, process = rng.choice((('cruise', 1), ('hold', 4), ('landing', 9)))
    aircraft = Aircraft(rng, 1000., noise=0., turn=0., climb=0., speed=0., phase=phase)
    gate, dt, variance, share = rng.choice((3, 5, 8)), rng.choice((.2, .5, 1.)), rng.choice((.25, 4.)), rng.uniform(.8, 1.2)
    fast, steps = rng.random() < .5, []
    for index in range(rng.randrange(2, 6)):
        aircraft.fly(dt)
        sensors = aircraft.everything()
        sensors['gnss']['uncertainty'] = {'position_variance_ned_m2': [variance]*3, 'velocity_variance_m2ps2': [.04]*3}
        del sensors['barometer']
        velocity = [0., 0., 0.]
        if index and fast:
            velocity[rng.randrange(3)] = math.sqrt(3*gate**2*share*(.08 + process*dt))
        elif index == 1:
            aircraft.latitude += math.sqrt(3*gate**2*share*(2*variance + dt*dt*.04 + process*dt**3/3))/111320
            sensors['gnss']['values']['latitude_deg'] = aircraft.latitude
        sensors['gnss']['values']['velocity_ned_mps'] = velocity
        steps.append((aircraft.record(sensors), aircraft.at + .05, {'gate_sigma': gate}))
    return steps


def quick_turns(rng):
    """Attitudes a few hundredths of a second apart: 5 degrees may always be noise, more only when there was time to turn."""
    aircraft = Aircraft(rng, rng.choice((0., 1000.)), noise=0., turn=0., speed=rng.choice((0., 0., 20.)), climb=0., heading=rng.choice((10., 358.)))
    steps = []
    for _ in range(rng.randrange(3, 9)):
        aircraft.fly(rng.choice((.02, .03, .033, .034, .04, .05)))
        aircraft.heading = (aircraft.heading + rng.choice((0., 1., 4.9, 5., 5.1, 5.5, 5.9, 6.1, 7.6, -5.1, -5.9))) % 360
        sensors = aircraft.everything()
        sensors['ahrs']['values'] = {'heading_deg': aircraft.heading, 'pitch_deg': rng.choice((0., 0., 5.5)), 'roll_deg': 0.}
        steps.append((aircraft.record(sensors), aircraft.at, None))
    return steps


def not_checked(rng):
    """What the receiver passes on without a look, now and then in a way nobody can read. It matters once the filter needs it, not before."""
    aircraft = Aircraft(rng, epoch(rng), noise=.3, speed=rng.choice((0., 0., 30.)), profile=rng.choice((None, None, KNOWN_BIAS)))
    silent, strange, steps = rng.random() < .8, rng.random() < .5, []
    for index in range(rng.randrange(2, 8)):
        aircraft.fly(rng.choice((.2, .2, 1.)))
        sensors = aircraft.everything()
        if silent:  # a vehicle that has not said yet which phase it is in
            del sensors['vehicle']
        packet = {}
        if rng.random() < .5:
            packet['report_hz'] = rng.choice(('fast', None, [10], {}, '10', b'10') if strange else (True, False, math.nan, math.inf, -1, 10, 2.5))
        if rng.random() < .15:
            sensors['ahrs']['uncertainty'] = rng.choice((None, [], 'none', 3) if aircraft.profile else ({}, None))
        if rng.random() < .1:
            sensors['gnss']['sample_time'] += rng.choice((5., -31., -40.))
        record = aircraft.record(sensors, **packet)
        phase = rng.choice(([], {}, ['cruise'], {'cruise': 1}) if strange else ('cruise', 'hold', 'landing', 'climb', 'default', 4, None))
        record['packet']['intent']['phase'] = phase if rng.random() < .6 else 'hold'
        steps.append((record, aircraft.at + rng.choice((0., .1, .1, .5, 2., 31.)), rng.choice((None, None, None, {'gate_sigma': 99}))))
    return steps


def run(steps):
    from types import SimpleNamespace
    from engine.live_twin.domains.uam.sensor_alignment import aligned_state
    previous, answers = None, []
    for record, target, settings in steps:
        try:
            answer = aligned_state(record, target, previous, settings) if settings is not None else aligned_state(record, target, previous)
        except Exception as error:
            # What cannot be read is a TypeError on both sides; its text was Python's own.
            answers.append((type(error).__name__, '' if isinstance(error, TypeError) else str(error)))
            continue
        # The signature is also read as text: the World hashes it into the name of a display context. The diagnostics go into
        # the live stream as text, where 0 is not 0.0; only a sender without points in its numbers sees that.
        answers.append(answer and (answer, repr(answer['posterior'].signature), None if record.get('whole_numbers') else
                                   {name: type(value).__name__ for name, value in vars(answer['diagnostics']).items()}))
        previous = answer and SimpleNamespace(entity_id='physical:' + record['packet'].get('aircraft_id', ''), continuity_id=record.get('continuity', 0),
                                              estimation_state=None if record.get('nothing_known') else answer['posterior'])
    return answers
