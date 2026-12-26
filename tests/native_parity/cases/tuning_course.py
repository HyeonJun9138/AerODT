"""vehicle_twin/tuning_course.py: the cost of a course, and whole courses on the plants. A course takes seconds: --count 200."""
import functools
import importlib.util
import math
import os
from pathlib import Path

COMPARE_INPUTS = False
os.environ['JSBSIM_DEBUG'] = '0'
NAMES = ('kp2a_v04', 'kp2c_v21')
SEGMENTS = ('hover', 'transition', 'cruise', 'reconversion')
FIGURES = ('hover_climb_iae', 'hover_climb_overshoot_mps', 'hover_step_height_rms_m', 'hover_rate_dps', 'transition_height_max_m', 'transition_time_s',
           'cruise_speed_rms_mps', 'cruise_sideslip_deg', 'reconversion_time_s', 'something_else')


@functools.lru_cache(maxsize=1)
def flights_case():
    spec = importlib.util.spec_from_file_location('flight_profile_case', Path(__file__).with_name('flight_profile.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def course(rng, segments=None, powertrain='python', tuning=None, charge=None, strength=None, wind=True):
    name = rng.choice(NAMES)
    segments = segments if segments is not None else [key for key in SEGMENTS if rng.random() < .5]
    return dict(name=name, segments=segments, tuning=tuning, charge=charge, powertrain=powertrain,
                wind=flights_case().flights_case().wind(rng, name, strength=strength) if wind and rng.random() < .7 else None)


def a_tuning(rng, low=.55, high=1.8):
    return {key: rng.uniform(low, high) for key in ('attitude_radps', 'yaw_radps', 'damping', 'velocity_gain', 'vertical_gain', 'altitude_hold_gain_per_s',
                                                    'position_hold_gain_per_s')}


def cases(rng, count):
    yield 'floors', [*FIGURES, 'x_dps', '_iae', 'max_m', 'm']
    for name_segments in (list(SEGMENTS), ['cruise'], ['reconversion', 'hover'], [], ['other']):
        yield 'course', course(rng, name_segments, tuning=a_tuning(rng))
    yield 'course', course(rng, list(SEGMENTS), 'vdt_dynamic', wind=False)
    for charge in (.004, .02, .05):
        yield 'course', course(rng, ['hover', 'cruise'], charge=charge)
    yield 'course', course(rng, list(SEGMENTS), tuning='refused')
    for trouble in ('lost', 'tip', 'high'):  # no numbers any more, on its back, and no ground below to take off from
        yield 'course', dict(course(rng, list(SEGMENTS)), trouble=trouble)
    for slow in ('acceleration_limit_mps2', 'deceleration_limit_mps2'):  # never on the wing, never off it
        yield 'course', dict(course(rng, ['transition', 'reconversion'], tuning=slow, wind=False), name='kp2a_v04')
    for trouble in ('library', 'runtime', 'overflow', 'value'):
        yield 'course', dict(course(rng, list(SEGMENTS)), trouble=trouble)
    for name in NAMES:  # out of the wing and past the time it is given
        yield 'course', dict(course(rng, ['reconversion'], tuning='deceleration_limit_mps2', wind=False), name=name)
    yield 'cost', {'climb_iae': 1.}, {}
    while True:
        if rng.random() < .88:
            baseline = {name: rng.choice([0., rng.uniform(0, 3), rng.uniform(0, .3)]) for name in FIGURES if rng.random() < .6}
            yield 'cost', {name: value*rng.choice([1., .5, rng.uniform(0, 4)]) for name, value in baseline.items() if rng.random() < .97}, baseline
        else:
            wild = rng.random() < .35
            yield 'course', course(rng, tuning=a_tuning(rng, .06, 5.) if wild else rng.choice([None, a_tuning(rng), {}]), charge=rng.choice([None, None, None, .03, .1]),
                                   strength=rng.choice([None, 1.]))


def run(case):
    from solutions.aam.aircraft_analysis.vehicle_twin import tuning_course as module
    kind, *given = case
    if kind == 'floors':
        return [module.floor_of(name) for name in given[0]], module.SEGMENTS, module.STEP_S
    if kind == 'cost':
        return module.course_cost(*given)
    with flights_case().breaking_plant() as broken:
        return fly(module, broken, *given)


def plain(value):
    """Python kept the numbers of numpy that a plant gave it."""
    if isinstance(value, dict):
        return {key: plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return type(value)(map(plain, value))
    return value.item() if hasattr(value, 'item') else value


def fly(module, broken, case):
    from engine.simulation.control.simple_flight.vdt_controller import LIMITS
    from models.vdt_kp2 import PACKAGE, PROFILES
    from solutions.aam.aircraft_analysis.vehicle_twin import flights
    from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import check_wind
    other = flights_case()
    model = next(item for item in other.catalog()['models'] if item['id'] == case['name'])
    if case['powertrain'] == 'vdt_dynamic':
        other.numbers_of_python()
    flight = flights.make_flight(other.site_of(('made', [dict(id='W', label='', label_en='', north_m=900., east_m=0.)], [])), model, PACKAGE,
                                 wind=check_wind(case['wind']) if case['wind'] else check_wind(), powertrain=case['powertrain'])
    runtime, tuning = flight.runtime, case['tuning']
    if case['charge'] is not None:
        runtime.battery.soc = case['charge']
    if tuning == 'refused':
        preset = {'gains': {'damping': -3}}
    elif isinstance(tuning, str):
        preset = {'profile': {tuning: .05 if tuning.startswith('acc') else .001}}
    elif tuning:
        holds = ('altitude_hold_gain_per_s', 'position_hold_gain_per_s')
        preset = dict(gains={key: PROFILES[case['name']][key]*value for key, value in tuning.items() if key not in holds},
                      limits={key: LIMITS[key]*tuning[key] for key in holds}, profile={'cruise_mps': 57. if case['name'] == 'kp2a_v04' else 21.})
    else:
        preset = tuning
    if case.get('trouble') == 'lost':
        runtime.fdm['ic/u-fps'] = math.nan
        runtime.fdm.run_ic()
    elif case.get('trouble') in ('library', 'runtime', 'overflow', 'value'):
        broken.update(error=other.broken_by(case['trouble']), after=4000)
    elif case.get('trouble'):
        other.flights_case().place(runtime, north_m=4., east_m=-3., height_m=300., roll_deg=130. if case['trouble'] == 'tip' else 0.)
    try:
        answer = module.fly_course(flight, case['segments'], preset)
    except (ValueError, KeyError, OverflowError) as error:
        answer = type(error).__name__, str(error)
    if case.get('trouble') == 'lost':
        flight.close()
        return plain(answer)
    state = runtime.observe()
    flight.close()
    return plain((answer, [state[key] for key in ('time_s', 'altitude_m', 'north_m', 'east_m', 'heading_deg', 'airspeed_mps')]))
