"""Aircraft and clock values that stand exactly on a limit of the forecast, where no random case lands: is it `<` or `<=`, and how
exact is a tolerance? And calls with nothing but the arguments they need. They belong to the random cases of five modules beside this
file, which also say how a case is run.

Near time 0 a clock value has room for a billionth of a second, and at latitude and longitude 0 metres and ECEF agree to the last bit.
"""
import importlib.util
import math
from pathlib import Path
import types

BESIDE = {}
for _name in ('kinematics_motion', 'observed_trajectory', 'uam_trajectory', 'uam_features', 'prediction_history'):
    _spec = importlib.util.spec_from_file_location(f'forecast_limits_{_name}', Path(__file__).with_name(f'{_name}.py'))
    BESIDE[_name] = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(BESIDE[_name])


def cases(rng, count):
    for name, limits in (('kinematics_motion', motion), ('observed_trajectory', straight_on), ('uam_trajectory', flights),
                         ('uam_features', features), ('prediction_history', history)):
        for case in limits():
            yield name, case
    for name in ('observed_trajectory', 'uam_trajectory', 'uam_features'):
        yield name, ('short',)


def motion():
    for before, now in ((None, 40.), (40., None), (None, None)):  # no turn is seen with one heading
        yield 'turn_rate_between', (before, now, 1., 3.)
    for gap in (-.5, 10., 9.999, 10.001):  # backwards by less than a second, and around the turn rate that is allowed
        yield 'turn_rate_between', (10., 40., gap, 3.)
        yield 'turn_rate_between', (40., 10., gap, 3.)
    for heading in (0, 0., 360.):  # no turn at all leaves the heading alone
        for turning in (None, 0, 0.):
            yield 'heading_after', (heading, turning, 300.)
    for turning in (5.7295779513082324e-08, 5.729577951308233e-08, 5.7295779513082e-08, 5.7295779513083e-08):  # the first two: 1e-9 rad/s
        for sign in (1, -1):
            yield 'advance_state', ((6378137., 0., 0.), (2., 200., 50.), (1., 0., 0.), sign*turning, 300.)


def straight_on():
    model = {'model_id': 'constant_velocity_v1', 'label': '등속 외삽', 'turn': False}
    here = dict(state_time=0., latitude_deg=37.5, longitude_deg=127., position_ecef_m=(-3.05e6, 4.05e6, 3.86e6),
                velocity_ecef_mps=(-40., -30., 12.), heading_deg=90., valid_until=None, observation_time=0.)
    # The last sample is at, just before or just after the end of what is covered.
    for seconds in (6.999999999, 7., 7.000000001, 7.0000000010005, 7.0000000009995, 7.000000002, 6.99999999899, 6.999999997, 291., 291.5):
        yield 'path', here, model, seconds, None, None
    for until in (1e-9, 5e-10, 1.-2e-9, 1.-1e-9, 1.-5e-10, 1., 1.+1e-9, 1.+3e-9, 2., 9., 10.):
        yield 'path', {**here, 'valid_until': until}, model, 10., None, None
    # Straight up: nothing is left over the ground, and the difference of the squares comes out just below zero.
    for latitude, longitude, speed in ((37.5, 12.5, 3.), (37.5, 12.5, 5.), (37.5, 12.5, 10.), (37.5, 3., 5.), (37.5, 127., 2.), (10., 127., 5.)):
        lat, lon = math.radians(latitude), math.radians(longitude)
        up = math.cos(lat)*math.cos(lon), math.cos(lat)*math.sin(lon), math.sin(lat)
        there = dict(latitude_deg=latitude, longitude_deg=longitude, velocity_ecef_mps=tuple(part*speed for part in up))
        yield 'path', {**here, **there}, model, 10, None, None


def placed(phase, *legs, north=0., east=0., up=0., latitude=0., heading=None, seconds=30, until=None, asked_at=0., **settings):
    """An aircraft at 300 m over (latitude, 0) at time 0. Its legs, (start, end, speed, phase), are in metres north, east and up from
    there. At latitude 0 that is exact: north is latitude * 111320, and a velocity in ECEF is (up, east, north)."""
    def spot(metres):
        return latitude+metres[0]/111320, metres[1]/111320, 300.+metres[2]
    entity = dict(entity_id='scenario:A', flight_phase=phase, state_time=0., latitude_deg=latitude, longitude_deg=0., altitude_m=300.,
                  position_ecef_m=BESIDE['uam_trajectory'].place(latitude, 0., 300.), velocity_ecef_mps=(up, east, north),
                  heading_deg=heading, valid_until=until, observation_time=0.)
    points = tuple((spot(start), spot(end), speed, name) for start, end, speed, name in legs)
    settings = {'target_index': 0, 'holding': False, **settings}
    return 'made', entity, dict(entity_id='scenario:A', state_time=asked_at, mission_id=None, phase=phase, waypoints=points, **settings), seconds


def flights():
    here = (0, 0, 0)
    ahead = here, (2000, 0, 0), 55., 'cruise'
    beside = (2000, 0, 0), (2000, 2000, 0), 55., 'cruise'
    beyond = (2000, 0, 0), (4000, 0, 0), 55., 'cruise'
    for latitude in (85., -85., 85.00000000000001):
        yield placed('cruise', ahead, north=50., latitude=latitude)
    for speed in (1., 1.0000000000000002, .9999999999999999):  # an established cruise, and a departure that has not begun
        yield placed('cruise', ahead, north=speed)
        yield placed('climb', (here, (500, 0, 60), 30., 'climb'), north=speed, target_index=1)
    for heading in (None, 0, 90.):  # the dwell before a departure ends at a sample
        yield placed('climb', (here, (500, 0, 60), 30., 'climb'), heading=heading, target_index=1)
        yield placed('climb', (here, here, 30., 'climb'), (here, (500, 0, 60), 30., 'climb'), heading=heading)
    for heading in (3., 47., 95., 181., 262., 278., 350.):  # and lasts as long as the turn, the shorter way round
        for north, east in ((500, 0), (30, 500), (-400, 90), (-60, -500), (300, -200)):
            yield placed('climb', (here, (north, east, 60), 30., 'climb'), heading=heading, target_index=1)
    for name, height in (('cruise', 4.), ('cruise', -4.), ('cruise', 1.), ('hold', 1.), ('hold', -1.), ('landing', 1.), ('takeoff', 1.),
                         ('descent', 4.)):
        end = .5, 0, height  # as far above or below as an end may be, and the last one or not
        yield placed(name, (here, end, 5., name), seconds=15)
        yield placed(name, (here, end, 5., name), (end, (300, 300, height), 20., name), seconds=15)
    for distance in (1., 10., 12., 35.):  # as near as an end counts as reached
        end = distance, 0, 0
        for name in ('cruise', 'descent', 'hold', 'landing', 'hold_return'):
            yield placed(name, (here, (distance, 0, -.5), 20., name), seconds=15)
            yield placed(name, (here, end, 20., name), (end, (distance, 400, 0), 20., name), north=5., seconds=15)
    for back, forward in ((11., 9.), (44., 36.), (165., 135.), (850., 150.), (2000., 150.)):  # 45 % of a leg, at most 150 m
        end = forward, 0, 0
        yield placed('cruise', ((-back, 0, 0), end, 55., 'cruise'), (end, (forward, 3000, 0), 55., 'climb'), north=40.)
    for north, up in ((.4, 0.), (.4000000000000001, 0.), (.4002, 0.), (0., .3), (0., .30000000000000004), (0., -.3), (.4, .3),
                      (.39999999999999997, .29999999999999993)):  # slow enough to stand; from .9 m it would still go nearer
        for distance in (.5, .9):
            yield placed('cruise', (here, (distance, 0, 0), 5., 'cruise'), north=north, up=up, seconds=15)
            yield placed('landing', (here, (distance, 0, 0), 5., 'landing'), north=north, up=up, seconds=15)
    for distance in (.1, .10000000000000002, .01, .010000000000000002, .009):  # too near to say in which direction
        yield placed('cruise', (here, (distance, 0, 0), 5., 'cruise'), east=2., seconds=10)
    slow = dict(seconds=15, descent_rate_mps=.5, climb_rate_mps=.5)
    for distance, height in ((10., -5.), (10., 5.), (12., -1.), (12., 1.), (12., -1.0000001), (30., -20.)):  # a steep approach
        end = distance, 0, height
        for north in (0., 7.):
            yield placed('descent', (here, end, 20., 'descent'), north=north, **slow)
            yield placed('hold_return', (here, end, 20., 'hold_return'), (end, (900, 0, height), 20., 'hold'), north=north, **slow)
    quick = dict(seconds=15, brake_mps2=5.)  # so that the descent holds it back and not the end of the leg
    for distance, height in ((12., -1.), (12., 1.), (12., -.5), (12., .5), (13.7, -3.1), (17.3, -7.7), (23.9, 5.3), (41.3, -11.9), (10., -.1), (10., .1)):
        end = distance, 0, height
        for rate in (.1, .3):
            yield placed('descent', (here, end, 20., 'descent'), north=3., descent_rate_mps=rate, climb_rate_mps=rate, **quick)
            yield placed('hold_return', (here, end, 20., 'hold_return'), (end, (900, 0, height), 20., 'hold_exit'), north=3.,
                         descent_rate_mps=rate, climb_rate_mps=rate, **quick)
    for brake in (.05, .1, .2, 5., 9.):  # from .2 to 5 m/s2
        yield placed('cruise', (here, (700, 300, 20), 40., 'cruise'), north=55., brake_mps2=brake, seconds=60)
        yield placed('hold', (here, (70, 30, 5), 40., 'hold'), north=9., brake_mps2=brake)
    for name in ('descent', 'landing', 'hold', 'hold_exit'):  # slower before a leg that is flown slowly
        for north in (38., 55.):
            yield placed('cruise', (here, (300, 0, 0), 55., 'cruise'), ((300, 0, 0), (900, 0, 0), 20., name), north=north)
    for index in range(12):  # what is flown on the wing after this leg counts, over all its corners
        first, second = (400+7.3*index, 3.1*index, 0), (700+11.9*index, 400-5.7*index, 0)
        third, last = (1300-13.1*index, 450+2.3*index, 0), (1500, 900, -40)
        yield placed('cruise', (here, first, 60., 'cruise'), (first, second, 60., 'climb'), (second, third, 60., 'cruise'),
                     (third, last, 20., 'descent'), north=55., seconds=60)
    for height in (math.nan, math.inf, -math.inf):
        way, entity, intent, seconds = placed('cruise', ahead, north=50.)
        yield way, dict(entity, altitude_m=height), intent, seconds
        yield way, dict(entity, altitude_m=height), None, seconds
    # The change to the reverse transition: at 30 m/s, and 30 * 20 + 400 = 1000 m before the end of the wing-borne part.
    for speed in (30., 30.000000000000004):
        yield placed('cruise', ahead, beyond, north=speed, reverse_margin_m=5000.)
    for distance in (1000., 1001.):
        end = distance, 0, 0
        yield placed('cruise', (here, end, 55., 'cruise'), north=10., reverse_margin_m=400.)
        yield placed('cruise', (here, (400, 0, 0), 55., 'cruise'), ((400, 0, 0), end, 55., 'climb'), north=10., reverse_margin_m=400.)
    for off in (100., 1500.):  # far beside its leg: how far ahead it looks shows in the way it comes back, slow and fast
        for north in (3., 20., 58.):
            for name in ('cruise', 'descent'):
                yield placed(name, ((-500, off, 0), (3000, off, 0), 60., name), ((3000, off, 0), (6000, 0, 0), 60., name), north=north,
                             seconds=60, approach_speed_mps=60.)
    for apart in (1e-6, -1e-6, 9.99e-7, 1.0000001e-6):  # an intent of another moment
        yield placed('cruise', ahead, north=50., asked_at=apart)
    # The state ends now, at a step or at a sample.
    for until in (0., 1e-9, 1.0005e-9, 2e-9, 1e-7, .2, .2000000005, .200000001, .400000001, .5, .500000001, .5000000012, 1., 8., 8.5):
        yield placed('cruise', ahead, beside, north=50., until=until)
    for speed in (0, 0., -0., -1e-300):  # a leg that is planned to be waited on
        yield placed('cruise', (here, (2000, 0, 0), speed, 'cruise'), north=50.)
    for limit in ('max_speed_mps', 'climb_rate_mps', 'descent_rate_mps', 'landing_rate_mps', 'approach_speed_mps', 'hold_speed_mps',
                  'brake_mps2', 'reverse_speed_mps', 'reverse_transition_s', 'reverse_margin_m', 'wing_recover_mps'):
        for value in (0., 1e-300):
            yield placed('cruise', ahead, north=50., **{limit: value})
    for seconds in (1e-9, 1.4e-9, .5, 10, 10., 10.000000000000002, 22., 141.5, 141.6, 240., 240.00000000000003):
        way, entity, intent, _ = placed('cruise', ahead, beside, north=50.)
        yield way, entity, intent, seconds
        yield way, entity, None, seconds
    for broken in (4094, 4095, 4096):  # it looks at 4096 legs
        yield 'many', broken


def features():
    entity = dict(latitude_deg=37.55, longitude_deg=127.01, altitude_m=300., velocity_ecef_mps=(10., -20., 5.), heading_deg=30., pitch_deg=2.,
                  roll_deg=-3., state_time=0.)
    row = tuple(float(value) for value in range(21))
    target = dict(start=(37.55, 127., 300.), end=(37.56, 127.02, 310.), speed_mps=50., phase='cruise')
    # How old the sample before may be.
    for gap in (1e-6, 1.0000000000000002e-6, 1.0005e-6, 9.999e-7, 2.5, 2.5000000000000004, 2.501, 2.502, 2.6, 0., -1.):
        yield 'feature_sample', (entity, [target], 12., (-gap, row))
    for metres in (0., 5e-7, 1e-6, 1.0005e-6, 2e-6, 1e-4, .3, .7):  # a leg too short to have a side
        north = dict(target, end=(37.55+metres/111320, 127., 310.))
        east = dict(target, start=(37.552, 127., 300.), end=(37.552, 127.+metres/88262.7, 310.))
        yield 'feature_sample', (entity, [north], 12., None)
        yield 'feature_sample', (entity, [east], 12., None)


def history():
    def sample(moment, name='scenario:A', key=None, shift=0.):
        return 'append', name, 'mission', moment, tuple(math.sin(index+moment)*150+shift for index in range(21)), key

    def window(end, step, count):
        return 'window', 'scenario:A', 'mission', end, step, count
    broken = [('append', 'scenario:A', 'mission', moment, sample(2.)[4], None) for moment in (math.nan, math.inf, -math.inf)]  # no clock
    yield {}, [broken[0], sample(1.), *broken, sample(2.), window(2., .5, 3)]
    crowd = [f'scenario:{index}' for index in range(10)]  # more aircraft than are kept
    yield {}, [*(sample(1., name) for name in crowd), *(('latest', name, 'mission') for name in crowd), sample(2., crowd[4]), sample(2., 'other')]
    yield {}, [sample(1.), sample(1., shift=5.), sample(1.1, shift=5.), sample(1.05), ('latest', 'scenario:A', 'mission'), window(1.05, .1, 1)]
    for settings in ({'retention_seconds': 100}, {'retention_seconds': 100, 'max_samples': 241}, {}):  # more samples than are kept
        yield settings, [*(sample(index*.25) for index in range(260)), window(259*.25, 1.2, None)]
    for gap in (2.5, 2.5000000000000004, 2.501, 2.502, 2.6, 3.):  # the longest hole that may be bridged
        moments = [0., 1., 1.+gap, 2.+gap]
        yield {}, [*map(sample, moments), *(window(moments[-1], (1.+gap)/4, count) for count in (1, 4, 5, 6))]
    for beyond in (0., 1e-7, 1.0005e-7, 5e-7, 9.99e-7, 1e-6, 1.0005e-6, 2e-6, -1e-7, -5e-7, -1e-6, -2e-6):  # around the first and the last sample
        kept = [sample(index*.5, key='a' if index < 7 else 'b', shift=index*3.) for index in range(13)]
        yield {}, [*kept, *(window(6.+beyond, *asked) for asked in ((.5, 13), (.25, 25), (.25, 9), (1., 3), (.5, 1)))]
    for end in (0., 1e-6, 1.0005e-6, -1e-6, -1.0005e-6, 1e-7, 1.0005e-7, 9.995e-8):  # the same around the only sample, and around the one at 0
        yield {}, [sample(0.), window(end, 1., 1)]
        yield {}, [sample(-1.), sample(0.), sample(1.), sample(2.), window(end, 1., 1)]
    for retention in (3., 2.9999999999999996, 0, -1.):  # when the oldest goes
        yield {'retention_seconds': retention}, [sample(index*1.) for index in range(8)]


def short_call(name):
    from engine.live_twin.domains.uam import trajectory
    from engine.live_twin.kinematics import observed_trajectory
    from intelligence.prediction.uam import uam_features
    aircraft = types.SimpleNamespace(**{**placed('cruise', north=50., heading=10.)[1], 'state_time': 5.}, pitch_deg=None, roll_deg=None)
    if name == 'observed_trajectory':
        return observed_trajectory.aircraft_trajectory(aircraft, {'turn': True}, 20.)
    if name == 'uam_trajectory':
        return trajectory.uam_trajectory(aircraft, 20.)
    leg = types.SimpleNamespace(start=(0., 0., 300.), end=(.01, .01, 310.), speed_mps=50., phase='cruise')
    return uam_features.feature_sample(aircraft, types.SimpleNamespace(waypoints=(leg,)), 3.)


def run(case):
    name, inner = case
    if inner[0] == 'short':
        return short_call(name)
    if inner[0] == 'many':  # more legs than are looked at, one of them broken
        way, entity, intent, _ = placed('cruise', *[((0, 0, 0), (2000, 0, 0), 55., 'cruise')]*4097, north=50.)
        points = list(intent['waypoints'])
        points[inner[1]] = (*points[0][:2], -1., 'cruise')
        inner = way, entity, dict(intent, waypoints=tuple(points)), .4
    return BESIDE[name].run(inner)
