"""engine/simulation/control/simple_flight/vdt_controller.py: the control law of a KP-2.

Most cases are flights: a simple aircraft does what the law asks while pilot, route, wind and presets change. What one step
answers decides where the next one starts, so one different bit would grow. vdt_controller_flights.py flies the real plants.
"""
import copy
import functools
import math
import random

COMPARE_INPUTS = False
AIRCRAFT = (('kp2a_v04', 'python'), ('kp2c_v21', 'python'), ('kp2c_v21', 'kfds'), ('kp2a_v04', 'vdt'), ('kp2c_v21', 'vdt'))
MODES = ('auto', 'nacelle', 'pitch', 'attitude', 'climb', 'path', 'staged', 'short_stop')
DT = .02
# Everything the runtimes, the flights and the tests read of a law.
MEMBERS = ('heading', 'tilt', 'manual_tilt', 'wind_tilt_deg', 'front_tilts', 'rear_duty_limit', 'rear_restart_s', 'altitude_goal',
           'handling_mode', 'pilot_pedal', 'wing_climb_ref', 'track_wind', 'turn_accel_mps2', 'hold_position', 'cruise',
           'route_speed_limit_mps', 'returning_to_hover', 'post_conversion_hover', 'surfaces', 'targets', 'ground_spool',
           'rollout_trim', 'diagnostics', 'blade', 'along_ref', 'pitch_ref_state', 'bank_ref_state', 'wing_pitch_ref',
           'accel_measured', 'last_along_speed', 'climb_accel', 'last_climb_speed', 'turn_speed_cap', 'turn_speed_armed', 'preset')
SETTINGS = ('limits', 'tuning', 'gains', 'defaults')


def cases(rng, count):
    yield from edges()
    while True:
        yield rng.choices(('flight', 'jumps', 'ground', 'parts', 'allocate', 'preset', 'tune'), (30, 40, 10, 8, 4, 6, 2))[0], rng.randrange(1 << 40)


def run(case):
    kind, *arguments = case
    return {'numbers': numbers, 'fresh': fresh, 'idle': idle, 'missing': missing, 'refused': refused, 'bounds': bounds, 'thresholds': thresholds,
            'single steps': single_steps,
            'who may turn': who_may_turn, 'purpose': purpose, 'preset': preset, 'tune': tune, 'flight': flight,
            'jumps': jumps, 'ground': ground, 'parts': parts, 'allocate': allocate}[kind](*arguments)


# ---- the aircraft

@functools.lru_cache(maxsize=None)
def stand(identifier, plant):
    """One aircraft of its own per process, and the profile it came with. Each case gives it another one."""
    if plant == 'vdt':
        model = delivered(stand(identifier, 'python')[0])
        from engine.dynamics.vdt.definition import profile
        return model, profile(identifier)
    from models.vdt_kp2 import PACKAGE, Kp2Definition
    model = Kp2Definition(identifier, PACKAGE, powertrain=plant)
    return model, model.profile


# The aircraft of the delivery in Python, as engine/dynamics/vdt/definition.py had it before C++.

def neutral_slopes(self):
    """Local d(coefficient)/d(normalized deflection) at neutral, as Kp2Definition.surface_slopes."""
    return [
        [
            ((t(3) - t(-3)) / 6 * angle if (t := self.tables.get(axis + "_" + suffix)) else 0.0)
            for axis in ("CD", "CS", "CL", "Cl", "Cm", "Cn")
        ]
        for suffix, angle in zip(('ail', 'lrv', 'rrv'), self.surface_limits_deg)
    ]


def slopes_in_body_axes(self, air, slopes):
    """Control increments in body axes about the CG, in the allocator's coefficient order.

    The delivery gives both forces and moments in stability axes at the
    aerodynamic reference point. Its rotation uses incidence, even with
    reversed flow as a tiltrotor slows to a hover.
    """
    u, _, w = air
    speed = math.hypot(u, w)
    ca, sa = (u / speed, w / speed) if speed else (1., 0.)
    x, y, z = self.aero_arm
    projected = []
    for drag, side, lift, roll, pitch, yaw in slopes:
        fx, fz = -ca * drag + sa * lift, -sa * drag - ca * lift
        projected.append((
            -fx, side, -fz,
            ca * roll - sa * yaw + (y * fz - z * side) / self.span,
            pitch + (z * fx - x * fz) / self.chord,
            sa * roll + ca * yaw + (x * side - y * fx) / self.span,
        ))
    return projected


def delivered(source):
    """An aircraft as the VDT plant describes it: a Python object, its tables Python functions in stability axes."""
    class Delivered:
        surface_slopes, body_surface_slopes = neutral_slopes, slopes_in_body_axes

    model = Delivered()
    for name in ('mass', 'area', 'span', 'chord', 'senses', 'gear_friction', 'surface_limits_deg', 'diameter', 'blade_min', 'blade_max', 'hover_rps'):
        setattr(model, name, getattr(source, name))
    # No rotor stands exactly opposite another one, as measured aircraft are.
    model.arms = [(x + .013*i, y*(1. + .004*i), z - .007*i) for i, (x, y, z) in enumerate(source.arms)]
    model.tables = {name: lambda row, column=0., table=table: table(row, column) for name, table in source.tables.items()}
    model.ct, model.cp = (lambda j, pitch=0.: source.ct(j, pitch)), (lambda j, pitch=0.: source.cp(j, pitch))
    model.aero_arm, model.incidence_blend_deg = (.07*source.chord, .002*source.span, -.03*source.span), (18, 34)
    return model


def aircraft(identifier, plant, changes=()):
    model, stock = stand(identifier, plant)
    model.profile = copy.deepcopy(stock)
    for path, value in changes:
        node = model.profile
        for key in path[:-1]:
            node = node[key]
        if value is None:
            node.pop(path[-1], None)
        else:
            node[path[-1]] = copy.deepcopy(value)
    return model


def controller(model, heading=0., ticks=5):
    from communication.python.vdt_control import VdtSimpleFlight
    from engine.simulation.control.simple_flight.vdt_controller import Kp2Controller
    size = model.mass*model.span**2
    return Kp2Controller(model, VdtSimpleFlight((.021*size, 0., -.0007*size, 0., .013*size, 0., -.0007*size, 0., .031*size)), heading, control_ticks=ticks)


TRIM = {'start_mps': 9, 'full_mps': 12, 'tail_norm': -.4, 'low_gain': .2, 'unload_start': .3, 'unload_full': .8, 'unloaded_gain': 2.5, 'full_updraft_mps': 1.5,
        'yaw_damping_s': .1, 'side_trim_fade_mps': 2.5, 'realign_deg': [6, 12], 'realign_full_mps': 7, 'preflight': {'start_mps': 6, 'full_mps': 10, 'tail_norm': .7},
        'crossload': {'friction_share': [.1, .5], 'heading_gain': 5, 'yaw_damping_s': .15, 'lateral_only': True}}


def trim(rng):
    """A schedule for the wheels, with some of its parts left out."""
    values = copy.deepcopy(TRIM)
    for key in ('side_trim_fade_mps', 'realign_deg', 'preflight', 'crossload'):
        if rng.random() < .35:
            values[key] = None
            if key == 'side_trim_fade_mps' or rng.random() < .5:
                del values[key]
    if values.get('crossload'):
        values['crossload']['lateral_only'] = rng.random() < .5
    if rng.random() < .4:
        values['idle_floor_ratio'] = rng.uniform(.1, .6)
    if rng.random() < .3:
        values['tail_norm'] = .8
    return values


def changed(rng, identifier, plant):
    """A few values of the profile that another aircraft has, or one not built yet might."""
    if rng.random() < .45:
        return []
    assist = {'max_offset_deg': 9, 'fade_start_deg': 12, 'fade_end_deg': 60, 'crossflow_mps': [.5, 3]}
    options = [
        (('route_turn_accel_mps2',), rng.choice((None, 4., 2.))), (('climb_release_gain_per_s',), rng.choice((None, .85, 6))),
        (('auto_braking_blend',), rng.choice((None, .5, 1.))), (('transition_tuning', 'yaw_assist'), rng.choice((None, assist))),
        (('transition_tuning', 'yaw_bandwidth'), rng.choice((None, {'tilt_deg': [3, 11, 32, 42], 'scale': .7, 'full_reverse_authority': .7}))),
        (('transition_tuning', 'return_sink_thrust_share'), rng.choice((None, .7))), (('transition_tuning', 'sink_tilt_reserve_deg'), rng.choice((None, 32))),
        (('hover_vertical_trim',), rng.choice((None, {'start_mps': 4, 'full_mps': 9, 'gain_boost': .3}))),
        (('wing_control',), rng.choice((None, {'track_wind_filter_s': 3., 'climb_slew_mps2': 1.2, 'pitch_filter_s': .12, 'rear_collective_filter_s': .18}))),
        (('surface_motion',), rng.choice((None, {'rate_deg_s': 60, 'load_ratio': [.04, .18]}))),
        (('acceleration_limit_mps2',), rng.choice((None, 1.8))), (('auto_deceleration_limit_mps2',), rng.choice((None, 2.5))),
        (('ground_wind_trim',), rng.choice((None, trim(rng)))), (('ground_roll_rate_gain_s',), rng.choice((None, 35))),
        (('ground_roll_gain_qbar_pa',), rng.choice((None, 35))), (('ground_wind_heading_gain',), 12)]
    if plant == 'vdt':
        support = {'accel_filter_s': .2, 'lookahead_s': .45, 'hold_deficit_mps': .25, 'wing_incidence_deg': 7.5, 'release_speed_ratio': 1.1}
        crossflow = {'return_slip_deg': [10, 24], 'hover_slip_deg': [26, 51], 'flow_mps': [2.5, 5.5], 'tilt_fade_deg': [39, 55], 'forward_floor_mps': .5,
                     'hover_yaw': {'heading_error_deg': [6, 18], 'clearance_m': [1.5, 3], 'max_tilt_deg': 16}, 'turn_gain_per_s': .8, 'rate_limit_radps': .7}
        options += [(('surface_motion',), {'rate_deg_s': 230, 'load_ratio': [.04, .18]}), (('conversion_support',), rng.choice((None, support))),
                    (('rotor_crossflow',), rng.choice((None, crossflow, crossflow | {'hover_yaw': None})))]
    changes = rng.sample(options, rng.randrange(1, 6))
    if any(path == ('ground_roll_rate_gain_s',) and value for path, value in changes):
        changes.append((('ground_wind_heading_gain',), 12))
    if plant == 'vdt' and any(path == ('surface_motion',) and value is None for path, value in changes):
        changes.append((('conversion_support',), None))  # it reads the other
    return changes


# ---- presets

RANGED = {'pedal_sideslip_limit_rad': (0., math.radians(15)), 'position_hold_gain_per_s': (.05, 2.), 'wing_climb_slew_mps2': (.5, 20.), 'wing_vertical_weight': (.1, 6.),
          'blade_fraction_max': (.1, 1.), 'turn_speed_accel_mps2': (1., 100.), 'turn_speed_release_mps2': (.05, 5.), 'turn_margin_min_tilt_deg': (0., 85.),
          'accel_jerk_mps3': (.1, 50.), 'pitch_rate_dps': (2., 120.), 'bank_rate_dps': (2., 120.), 'shaping_min_airspeed_mps': (0., 100.),
          'conversion_accel_margin_mps2': (0., 5.), 'conversion_fold_deg_per_mps2': (1., 100.), 'conversion_accel_filter_s': (.05, 5.),
          'tail_lift_compensation': (0., 1.), 'hover_pitch_limit_rad': (.1, .7), 'hover_bank_limit_rad': (.1, .8)}
FREE = ('pitch_limit_rad', 'bank_limit_rad', 'lateral_accel_mps2', 'climb_accel_mps2', 'sink_accel_mps2', 'altitude_hold_gain_per_s', 'altitude_hold_rate_mps',
        'tilt_floor_deg', 'tilt_span_deg', 'lift_tilt_span_deg')
PROFILE = {'hover_acceleration_limit_mps2': (.1, 6.), 'cruise_acceleration_limit_mps2': (.1, 6.), 'auto_deceleration_limit_mps2': (.1, 6.),
           'braking_blend_start_mps': (.5, 120.), 'braking_blend_full_mps': (.5, 120.), 'auto_braking_blend': (0., 1.), 'climb_release_gain_per_s': (.1, 40.)}
SCALED = {'cruise_mps': 1., 'transition_start_mps': 1., 'full_tilt_mps': 1., 'acceleration_limit_mps2': 1., 'turn_jerk_mps3': 1., 'tilt_rate_deg_s': 1.}
HANDLING = {'climb_angle_deg': (0., 20.), 'descent_angle_deg': (0., 20.), 'tilt_rate_factor': (0., 3.), 'speed_up_mps': (0., 12.), 'speed_down_mps': (0., 12.),
            'turn_accel_mps2': (0., 9.), 'return_tilt_rate_factor': (.1, 3.), 'return_deceleration_mps2': (.1, 6.)}


def within(rng, low, high):
    return rng.choice((rng.uniform(low, high), rng.uniform(low, high), float(low), high, round(rng.uniform(low, high), 1)))


def some_preset(rng, model, shipped=.5):
    """One of the package, or numbers of which most are allowed."""
    from engine.simulation.control.simple_flight.vdt_controller import LIMITS
    package = list(model.profile['tuning_presets'].values())
    if rng.random() < shipped:
        return copy.deepcopy(rng.choice(package))
    preset = {}
    if rng.random() < .8:
        limits = {key: within(rng, *RANGED[key]) for key in rng.sample(list(RANGED), rng.randrange(1, 8))}
        limits.update((key, LIMITS[key]*rng.uniform(.4, 1.6)) for key in rng.sample(FREE, rng.randrange(0, 4)))
        for key in ('accel_jerk_mps3', 'pitch_rate_dps', 'bank_rate_dps', 'conversion_accel_margin_mps2'):
            if rng.random() < .1:
                limits[key] = math.inf
        preset['limits'] = limits
    if rng.random() < .7:
        profile = {key: within(rng, *PROFILE[key]) for key in rng.sample(list(PROFILE), rng.randrange(1, 4))}
        profile.update((key, model.profile.get(key, 2.)*rng.uniform(.8, 1.25)) for key in rng.sample(list(SCALED)[:5], rng.randrange(0, 3)))
        profile.update((key, model.profile.get(of, 2.)*rng.uniform(.5, 1.5)) for key, of in rng.sample((
            ('deceleration_limit_mps2', 'acceleration_limit_mps2'), ('blade_reference_mps', 'cruise_mps'), ('conversion_tilt_rate_deg_s', 'tilt_rate_deg_s')),
            rng.randrange(0, 3)))
        preset['profile'] = profile
    if rng.random() < .5:
        preset['handling'] = {mode: {key: within(rng, *HANDLING[key]) for key in rng.sample(list(HANDLING), rng.randrange(0, 6))}
                              for mode in rng.sample(('cinema', 'normal', 'sport'), rng.randrange(0, 4))}
    if rng.random() < .5:
        preset['gains'] = {key: model.profile[key]*rng.choice((.4, 2, rng.uniform(.4, 2.))) for key in
                           rng.sample(('attitude_radps', 'yaw_radps', 'damping', 'velocity_gain', 'vertical_gain', 'tilt_rate_deg_s'), rng.randrange(0, 5))}
    return preset


def in_order(settings):
    """The order of the names follows the preset in one, a fixed table in the other: nobody reads it."""
    return sorted((key, in_order(value) if isinstance(value, dict) else value) for key, value in settings.items())


def attempt(function, *arguments):
    try:
        return function(*arguments)
    except (ValueError, KeyError, TypeError, OverflowError) as error:
        return type(error).__name__, str(error)


def checked(control, preset):
    answer = attempt(control.check_tuning, preset)
    return [in_order(part) for part in answer] if isinstance(answer[0], dict) else answer


WRONG = (None, True, False, '1', '', [], [1.], {}, math.nan, -1, 0, -0., 1e308, 1e309, -math.inf, math.inf, 10**400, -10**400, 1 << 70, 3, 1e-320)


def preset(seed):
    """What `check_tuning` answers to numbers of all kinds."""
    rng = random.Random(seed)
    model = aircraft(*rng.choice(AIRCRAFT))
    control, answers = controller(model), []
    for _ in range(6):
        given = some_preset(rng, model, .1)
        if rng.random() < .6:
            section = rng.choice(('limits', 'profile', 'handling', 'gains'))
            values = given.get(section) or {}
            if section == 'handling':
                mode = rng.choice(('cinema', 'normal', 'sport', 'other', 3))
                values[mode] = rng.choice(({}, {rng.choice(list(HANDLING) + ['speed']): rng.choice(WRONG)}, rng.choice(WRONG)))
            else:
                known = {'limits': [*RANGED, *FREE], 'profile': [*PROFILE, *SCALED], 'gains': ['attitude_radps', 'damping']}[section]
                values[rng.choice((*known, 'cruise_mps', 'accel_jerk_mps3', 'other', '', 3))] = rng.choice(WRONG)
            given[section] = values
        if rng.random() < .15:
            given[rng.choice(('limits', 'profile', 'handling', 'gains', 'name', 'summary_en', 'extra', 5))] = rng.choice(WRONG)
        if rng.random() < .05:
            given = rng.choice((*WRONG, [given]))
        answers.append(checked(control, given))
        if rng.random() < .5:
            answers.append(attempt(control.apply_tuning, rng.choice(('one', None)), given))
            answers.append(settings(control))
    return answers


def settings(control):
    return [control.preset, *(in_order(getattr(control, name)) for name in SETTINGS), in_order(control.handling_tuning),
            *(control.cfg(key) for key in (*PROFILE, *SCALED, 'deceleration_limit_mps2', 'blade_reference_mps', 'conversion_tilt_rate_deg_s', 'handling', 'none')),
            control.cfg('deceleration_limit_mps2', 7.5), control.cfg('none', 3), *(in_order(control.handling(mode)) for mode in ('cinema', 'normal', 'sport'))]


def tune(seed):
    rng = random.Random(seed)
    model = aircraft(*rng.choice(AIRCRAFT))
    control, answers = controller(model), []
    names = list(control.defaults)
    for _ in range(12):
        changes = {rng.choice(names): model.profile[names[0]]*rng.uniform(.1, 2.5) if rng.random() < .2 else None for _ in range(rng.randrange(1, 4))}
        changes = {key: control.defaults[key]*rng.choice((rng.uniform(.3, 2.2), .4, 2, 1)) if value is None else value for key, value in changes.items()}
        if rng.random() < .3:
            changes[rng.choice((*names, 'other', 4))] = rng.choice((*WRONG, int(control.defaults[names[0]])))
        answers.append(attempt(control.tune, rng.choice((changes, changes, changes, changes, changes, *WRONG[:8]))))
        answers.append(in_order(control.gains))
    return answers


REFUSED = (None, {}, [], 'comfort', 0, {'limits': None}, {'limits': []}, {'limits': ''}, {'profile': ''}, {'handling': False}, {'gains': 0}, {'other': {}},
           {'name': 3, 'name_en': None, 'summary': [], 'summary_en': {}}, {'handling': {'other': {}}}, {'handling': {'sport': None}}, {'handling': {'sport': 1}},
           {'handling': {'sport': {'climb_angle_deg': -1}}}, {'handling': {'sport': {'climb_angle_deg': 0}}}, {'handling': {'sport': {'speed': 1}}},
           {'limits': {'hover_pitch_limit_rad': .3}}, {'limits': {'hover_acceleration_limit_mps2': 1.}}, {'limits': {'tilt_floor_deg': 280.}},
           {'limits': {'tilt_floor_deg': 280.1}}, {'limits': {'tilt_floor_deg': math.inf}}, {'limits': {'accel_jerk_mps3': math.inf}},
           {'limits': {'turn_speed_accel_mps2': math.inf}}, {'limits': {'tilt_floor_deg': 1e-300}}, {'limits': {'pitch_limit_rad': 1, 'bank_limit_rad': True}},
           {'profile': {'cruise_mps': 10**400}}, {'profile': {'cruise_mps': 1e308}}, {'profile': {'cruise_mps': 9.9e307}}, {'profile': {'span_m': 3}},
           {'profile': {'return_tilt_rate_factor': 1.}}, {'profile': {'full_tilt_mps': 2}}, {'profile': {'transition_start_mps': 60}},
           {'profile': {'transition_start_mps': 5., 'full_tilt_mps': 5.}}, {'profile': {'braking_blend_start_mps': 100}}, {'profile': {'braking_blend_full_mps': 1}},
           {'profile': {'braking_blend_start_mps': 9., 'braking_blend_full_mps': 9.}}, {'profile': {'braking_blend_start_mps': 9., 'braking_blend_full_mps': 10}},
           {'gains': {'cruise_mps': 1}}, {'gains': {'damping': .37}}, {'gains': {'damping': .38}}, {'gains': {'damping': 1.9}}, {'gains': {'damping': 1.91}},
           {'gains': {'damping': '1'}}, {3: {}}, {'limits': {3: 1}}, {'handling': {3: {}}}, {'handling': {'sport': {3: 1}}}, {'gains': {3: 1}}, {'profile': {3: 1}})


def refused(identifier):
    control = controller(aircraft(identifier, 'python'))
    return [checked(control, given) for given in REFUSED]


def bounds(identifier):
    """Every accepted range at its ends and one bit beyond them."""
    control, answers = controller(aircraft(identifier, 'python')), []
    for section, ranges in (('limits', RANGED), ('profile', PROFILE), ('handling', HANDLING)):
        for name, (low, high) in ranges.items():
            for value in (low, math.nextafter(low, -math.inf), -low, high, int(high), math.nextafter(high, math.inf), high + .4):
                values = {name: value}
                answers.append((name, value, checked(control, {section: {'sport': values} if section == 'handling' else values})))
    return answers


# ---- a simple aircraft

def rotated(roll, pitch, yaw, north, east, down):
    cr, sr, cp, sp, cy, sy = math.cos(roll), math.sin(roll), math.cos(pitch), math.sin(pitch), math.cos(yaw), math.sin(yaw)
    return (cp*cy*north + cp*sy*east - sp*down, (sr*sp*cy - cr*sy)*north + (sr*sp*sy + cr*cy)*east + sr*cp*down,
            (cr*sp*cy + sr*sy)*north + (cr*sp*sy - sr*cy)*east + cr*cp*down)


class Craft:
    """It goes where its loads push it: tables of the aircraft for the wing and the tail, lags for the drives and the hinges."""

    def __init__(self, model, rng, control):
        self.model, self.rng, self.control = model, rng, control
        self.weight = model.mass*9.80665
        self.slopes = model.surface_slopes()
        self.north = self.east = self.vn = self.ve = self.vz = self.roll = self.pitch = 0.
        self.yaw, self.rates, self.wind = control.heading, [0., 0., 0.], (0., 0., 0.)
        self.height, self.grounded = 30., False
        self.tilts, self.surfaces, self.thrust = [0., 0.], [0., 0., 0.], [self.weight/4]*4
        self.bus_v, self.rho = rng.uniform(.9, 1.)*(700. if model.mass > 200 else 44.), rng.uniform(1.05, 1.23)
        self.force = self.moment = (0., 0., 0.)

    def put(self, speed, tilt, climb=0.):
        """At an airspeed along the nose, the hinges where they belong."""
        self.vn, self.ve, self.vz = speed*math.cos(self.yaw) + self.wind[0], speed*math.sin(self.yaw) + self.wind[1], climb
        self.tilts = [tilt, tilt]
        self.thrust = [self.weight/4*max(.05, 1. - (tilt/90.)**.5)]*4
        self.pitch = self.rng.uniform(-.02, .12)
        self.control.tilt, self.control.targets = tilt, list(self.thrust)

    def scatter(self, start, full):
        """Somewhere else entirely, as far as an aircraft of this size may come."""
        rng = self.rng
        self.grounded = rng.random() < .08
        self.roll, self.pitch, self.yaw = rng.gauss(0, .15), rng.gauss(0, .12), rng.uniform(-3.3, 3.3)
        self.rates = [rng.gauss(0, .2) for _ in range(3)]
        self.wind = tuple(rng.choice((0., rng.gauss(0, start*.8), rng.gauss(0, .3*full))) for _ in range(2)) + (rng.choice((0., rng.gauss(0, 1.5))),)
        tilt = rng.choice((0., 90., rng.uniform(0, 90), rng.uniform(0, 90)))
        self.put(rng.choice((rng.uniform(0, 1.3)*full, rng.gauss(0, start), tilt/90.*full*rng.uniform(.8, 1.3))), tilt, rng.gauss(0, 1.2))
        self.tilts = [min(90., max(0., tilt + rng.choice((0., rng.gauss(0, 2))))) for _ in range(2)]
        self.north, self.east = self.north + rng.gauss(0, 3), self.east + rng.gauss(0, 3)
        self.height = rng.choice((rng.uniform(0, 12), rng.uniform(8, 200)))
        self.surfaces = [max(-1., min(1., rng.gauss(0, .4))) for _ in range(3)]
        self.thrust = [self.weight/4*rng.uniform(0, 1.6) for _ in range(4)]

    def top_speed(self, axial, rho, blade, bus_v, duty):
        """How fast a rotor can turn, in turns per second: less with thicker air, more pitch and an emptier pack."""
        full = 44. if self.model.mass < 200 else 700.
        return self.model.hover_rps*1.45*duty*bus_v/full*math.sqrt(1.225/rho)*(1. - .006*(blade - self.model.blade_min)) + .01*axial

    def capacity(self, i, axial, rho, blade, bus_v, duty):
        n = self.top_speed(axial, rho, self.blade(i, axial, blade), bus_v, duty) + .001*i
        return rho*n*n*self.model.diameter**4*self.model.ct(axial/(n*self.model.diameter), blade)

    def blade(self, i, axial, blade):
        """The runtime of the VDT plant asks the law about this very step."""
        scheduled = self.model.blade_min + min(self.model.blade_max - self.model.blade_min, .35*axial)
        control = self.control
        wing_borne = control.cruise and control.tilt >= 85. and axial >= control.cfg('full_tilt_mps')*.9
        return scheduled if i in (1, 3) else blade if wing_borne else max(blade, scheduled)

    def feedback(self):
        m, rng = self.model, self.rng
        air = rotated(self.roll, self.pitch, self.yaw, self.vn - self.wind[0], self.ve - self.wind[1], -self.vz - self.wind[2])
        u, v, w = air
        qbar = .5*self.rho*(u*u + v*v + w*w)
        load, alpha, beta = qbar*m.area, math.atan2(w, u), math.atan2(v, 1. + math.hypot(u, w))
        lift, drag = m.tables['CL'](math.degrees(alpha), 0.), m.tables['CD'](math.degrees(alpha), 0.)
        ca, sa = math.cos(alpha), math.sin(alpha)
        p, q, r = self.rates
        force = [load*(lift*sa - drag*ca), -.6*load*beta, -load*(lift*ca + drag*sa)]
        moment = [load*m.span*(-.05*beta - .01*p), load*m.chord*(-.15*alpha - .05*q), load*m.span*(.06*beta - .02*r)]
        for (cd, cs, cl, roll, pitch, yaw), at in zip(self.slopes, self.surfaces):
            force = [force[0] - load*cd*at, force[1] + load*cs*at, force[2] - load*cl*at]
            moment = [moment[0] + load*m.span*roll*at, moment[1] + load*m.chord*pitch*at, moment[2] + load*m.span*yaw*at]
        self.force, self.moment = tuple(force), tuple(moment)
        blurred = lambda values, share: tuple(value + rng.gauss(0, share) for value in values)
        state = dict(angles=(self.roll, self.pitch, self.yaw), rates=tuple(self.rates), velocity=(self.vn, self.ve, self.vz), body_air=air, forward=u,
                     front_tilts=tuple(self.tilts), tilt_deg=sum(self.tilts)*.5, height=self.height, position=(self.north, self.east), grounded=self.grounded,
                     wind=self.wind, available_rps=self.top_speed, bus_v=self.bus_v, qbar=qbar, rho=self.rho, thrust=blurred(self.thrust, 1e-4*self.weight),
                     rpm=tuple(60.*m.hover_rps*math.sqrt(max(0., 4*thrust/self.weight)) for thrust in self.thrust), drag_torque=(0.,)*4,
                     aero_force=blurred(force, 1e-4*self.weight), aero_moment=blurred(moment, 1e-5*self.weight), surfaces=tuple(self.surfaces))
        if hasattr(m, 'aero_arm'):
            state.update(rotor_blade=self.blade, thrust_capacity=self.capacity)
        return state

    def follow(self, dt):
        """One step of doing what the law has just asked."""
        m, control = self.model, self.control
        self.tilts = list(control.front_tilts)
        self.surfaces = [at + max(-.3, min(.3, goal - at)) for at, goal in zip(self.surfaces, control.surfaces)]
        self.thrust = [at + (goal - at)*min(1., dt/.12) for at, goal in zip(self.thrust, control.targets)]
        force, moment = list(self.force), list(self.moment)
        for i, ((x, y, z), sense, thrust) in enumerate(zip(m.arms, m.senses, self.thrust)):
            tilt = math.radians(self.tilts[1 if i == 0 else 0]) if i in (0, 2) else 0.
            fx, fz, torque = math.sin(tilt)*thrust, -math.cos(tilt)*thrust, .03*m.diameter*sense*thrust
            force = [force[0] + fx, force[1], force[2] + fz]
            moment = [moment[0] + y*fz - torque*math.sin(tilt), moment[1] + z*fx - x*fz, moment[2] - y*fx + torque*math.cos(tilt)]
        size = m.mass*m.span**2
        self.rates = [rate + dt*turning/(share*size) for rate, turning, share in zip(self.rates, moment, (.021, .013, .031))]
        self.rates = [max(-2., min(2., rate)) for rate in self.rates]
        self.roll, self.pitch = (max(-1.1, min(1.1, angle + dt*rate)) for angle, rate in zip((self.roll, self.pitch), self.rates))
        self.yaw = math.remainder(self.yaw + dt*self.rates[2], 2*math.pi)
        # Body to north, east, down: the rows of the rotation as columns.
        axes = [rotated(self.roll, self.pitch, self.yaw, *axis) for axis in ((1., 0., 0.), (0., 1., 0.), (0., 0., 1.))]
        north, east, down = (sum(a*f for a, f in zip(axis, force))/m.mass for axis in axes)
        self.vn, self.ve, self.vz = self.vn + dt*north, self.ve + dt*east, self.vz - dt*(down + 9.80665)
        self.height += dt*self.vz
        self.grounded = self.height <= 0.
        if self.grounded:
            self.height, self.vz, self.roll, self.pitch = 0., max(0., self.vz), .3*self.roll, .3*self.pitch
            self.rates = [.3*rate for rate in self.rates]
            self.vn, self.ve = self.vn*(1. - dt), self.ve*(1. - dt)
        self.north, self.east = self.north + dt*self.vn, self.east + dt*self.ve


# ---- flights

def seen(control, whole=True):
    answer = [getattr(control, name) for name in (MEMBERS if whole else ('targets', 'surfaces', 'front_tilts', 'tilt', 'blade', 'rear_duty_limit', 'diagnostics'))]
    if whole:
        pair, transition = control.nacelles, control.transition
        answer += [list(pair.angles), list(pair.rates), pair.target, pair.acceleration, transition.snapshot(), transition.height_goal, transition.cruise,
                   transition.handover_left_s, in_order(control.gains), control.slopes]
    return copy.deepcopy(answer)


def pilot(rng, control, craft, command):
    """Something changes: pilot, route, wind, preset. `command` is what the law is given from then on."""
    profile, transition = control.profile, control.transition
    cruise = profile['cruise_mps']
    kind = rng.randrange(22)
    if kind < 4:
        command[:] = [rng.choice((0., rng.gauss(0, .3*cruise))), rng.choice((0., rng.gauss(0, .3*cruise))), rng.choice((0., 0., rng.gauss(0, 1.5))),
                      rng.choice((0., 0., rng.gauss(0, 12)))]
    elif kind < 7:
        control.cruise, control.manual_tilt = not control.cruise, None
    elif kind == 7:
        control.manual_tilt = rng.choice((None, 0, 90, 0., 90., rng.uniform(0, 90), 10))
    elif kind == 8:
        mode = control.handling_mode = rng.choice((None, 'cinema', 'normal', 'sport'))
        transition.handling = mode or 'normal'
    elif kind == 9:
        control.pilot_pedal = rng.choice((None, 0., rng.uniform(-1, 1), -1.))
    elif kind == 10:
        control.wind_tilt_deg = rng.choice((0., rng.uniform(0, 20)))
    elif kind == 11:
        control.route_speed_limit_mps = rng.choice((None, rng.uniform(.6, 1.1)*cruise))
    elif kind == 12:
        control.rollout_trim = rng.choice((None, trim(rng), profile.get('ground_wind_trim')))
    elif kind == 13:
        transition.select('forward', rng.choice(MODES[:-1]))
        transition.select('reverse', rng.choice(MODES))
    elif kind == 14:
        transition.route_height, transition.follow_route_height = rng.choice((None, craft.height + rng.gauss(0, 10))), rng.random() < .5
    elif kind == 15:
        transition.pilot_vertical, transition.pilot_lateral, transition.pilot_forward = rng.random() < .3, rng.random() < .3, rng.choice((0., rng.uniform(-1, 1)))
    elif kind == 16:
        transition.forward_rate_limit_deg_s = rng.choice((None, rng.uniform(1, 8)))
    elif kind == 17:
        craft.wind = (rng.gauss(0, .25*cruise), rng.gauss(0, .25*cruise), rng.choice((0., rng.gauss(0, 1.5))))
    elif kind == 18:
        if rng.random() < .3:
            control.apply_tuning(None, None)
        else:
            attempt(control.apply_tuning, 'given', some_preset(rng, control.model))
    elif kind == 19:
        name = rng.choice(list(control.defaults))
        attempt(control.tune, {name: control.defaults[name]*rng.uniform(.5, 1.9)})
    elif kind == 20:
        craft.vz += rng.gauss(0, 1.5)
        craft.rates = [rate + rng.gauss(0, .15) for rate in craft.rates]
    else:
        control.track_wind = None
        control.heading += rng.gauss(0, .3)


def begin(rng, craft, stage):
    control, profile = craft.control, craft.model.profile
    start, full, cruise = profile['transition_start_mps'], profile['full_tilt_mps'], profile['cruise_mps']
    craft.wind = rng.choice(((0., 0., 0.), (rng.gauss(0, 3), rng.gauss(0, 3), rng.gauss(0, .5))))
    if stage == 'ground':
        craft.height, craft.grounded, craft.thrust = 0., True, [0.]*4
    elif stage == 'hover':
        craft.put(rng.choice((0., rng.gauss(0, .5*start))), rng.choice((0., 0., rng.uniform(0, 12))), rng.gauss(0, .5))
        control.cruise = rng.random() < .3
    elif stage == 'landing':
        craft.put(rng.gauss(0, .2*start), 0., rng.uniform(-1.2, -.3))
        craft.height = rng.uniform(.05, .4)
    else:
        share = rng.random()
        speed = {'converting': start + share*(full - start), 'wing': rng.uniform(full, 1.1*cruise), 'returning': start + share*(cruise - start)}[stage]
        craft.put(speed, 90. if stage == 'wing' else 90.*share, rng.gauss(0, .5))
        craft.height = rng.uniform(10, 200)
        control.cruise = True
        if stage != 'converting' or rng.random() < .5:  # it has been flying like this
            control.update(craft.feedback(), (0., 0., 0., 0.), DT)
            control.tilt = craft.tilts[0]
        control.cruise = stage != 'returning'
        control.turn_speed_armed = stage == 'wing' and rng.random() < .7


def routine(rng, control, stage):
    """What pilots and routes often do and chance seldom brings together: {step: the command from then on}."""
    chance, later = rng.random(), rng.randrange(5, 30)
    if stage == 'hover' and chance < .2:  # a forward transition that waits for the first tilt stage
        control.transition.select('forward', 'staged')
        control.cruise = True
        return {0: [0.]*4}
    if stage == 'wing' and chance < .25:  # climb by hand and level off
        control.handling_mode = rng.choice(('cinema', 'normal', 'sport'))
        return {0: [0., 0., rng.uniform(.5, 3), 0.], later: [0.]*4}
    if stage == 'wing' and chance < .5:  # turn as fast as a preset allows
        control.apply_tuning('turns', {'limits': {'turn_speed_accel_mps2': rng.uniform(1, 4), 'turn_speed_release_mps2': rng.uniform(.05, 5)}})
        return {0: [0., 0., 0., rng.uniform(5, 30)], later: [0., 0., 0., rng.uniform(0, 5)]}
    if stage == 'returning' and chance < .3:  # wait halfway
        control.transition.select('reverse', 'staged')
        return {0: [0.]*4}
    if chance > .85:  # a soft ride above some speed
        control.apply_tuning('soft', {'limits': {'accel_jerk_mps3': rng.uniform(.1, 5), 'pitch_rate_dps': rng.uniform(2, 20), 'bank_rate_dps': rng.uniform(2, 40),
                                                 'shaping_min_airspeed_mps': rng.uniform(0, 1.2)*control.profile['full_tilt_mps']}})
    return {}


def flight(seed):
    """Some seconds of flight in which now and then something changes."""
    rng = random.Random(seed)
    identifier, plant = rng.choice(AIRCRAFT)
    model = aircraft(identifier, plant, changed(rng, identifier, plant))
    control = controller(model, rng.uniform(-3, 3), rng.choice((2, 5, 20)))
    craft = Craft(model, rng, control)
    stage = rng.choice(('ground', 'hover', 'landing', 'converting', 'wing', 'returning'))
    begin(rng, craft, stage)
    command = [0., 0., {'ground': rng.choice((0., 1.5)), 'landing': -.8}.get(stage, rng.choice((0., rng.gauss(0, 1)))), rng.choice((0., rng.gauss(0, 6)))]
    for _ in range(rng.randrange(0, 4)):
        pilot(rng, control, craft, command)
    planned, dt, answers = routine(rng, control, stage), rng.choice((DT, DT, .05, .1)), []
    for step in range(rng.randrange(20, 90)):
        command[:] = planned.get(step, command)
        if rng.random() < .05:
            pilot(rng, control, craft, command)
        control.update(craft.feedback(), tuple(command), dt)
        craft.follow(dt)
        answers.append(seen(control, step % 6 == 0))
    return answers


SUPPORT = {'accel_filter_s': .2, 'lookahead_s': .45, 'hold_deficit_mps': .25, 'wing_incidence_deg': 5., 'release_speed_ratio': 1.1}
# What chance seldom brings about: {name: (changes of the profile, preset, handling, cruise, speed as a share of full tilt, tilt, climb, push, method)}.
# `push` speeds the aircraft up (m/s2) beyond what its rotors do.
PURPOSES = {
    'conversion too fast': ([], {'limits': {'conversion_accel_margin_mps2': .1, 'conversion_fold_deg_per_mps2': 12., 'conversion_accel_filter_s': .1}}, None, True, .8, 50., 0., 9., 'auto'),
    'far too fast': ([], {'limits': {'conversion_accel_margin_mps2': 0., 'conversion_fold_deg_per_mps2': 100., 'conversion_accel_filter_s': .05}}, None, True, .7, 30., 0., 30., 'auto'),
    'return at its own rate': ([], {'handling': {'sport': {'return_tilt_rate_factor': 2.1, 'return_deceleration_mps2': .6}}}, 'sport', False, 1.05, 80., 0., 0., 'auto'),
    'return with a braking limit': ([], {'profile': {'deceleration_limit_mps2': 1.1}}, 'normal', False, 1.05, 80., 0., 0., 'auto'),
    'return with an acceleration limit': ([], {'profile': {'acceleration_limit_mps2': 1.1}, 'handling': {'normal': {'return_deceleration_mps2': .5}}}, 'normal', False, 1., 70., 0., 0., 'auto'),
    'brake by itself': ([(('auto_deceleration_limit_mps2',), 4.5)], None, None, False, 1.2, 80., 0., 0., 'auto'),
    'brake by hand': ([(('auto_deceleration_limit_mps2',), 4.5)], None, 'sport', False, 1.2, 80., 0., 0., 'auto'),
    'little help of the tail': ([], {'limits': {'tail_lift_compensation': .4}}, None, True, 1.2, 80., 0., 0., 'auto'),
    'a wing speed of its own': ([], {'profile': {'cruise_acceleration_limit_mps2': .5}}, None, True, 1.02, 90., 0., -4., 'auto'),
    'short stop': ([(('transition_tuning', 'short_stop_low_speed_pitch_deg'), 28.)], None, None, False, .8, 60., 0., 0., 'short_stop'),
    'short stop with a preset': ([(('transition_tuning', 'short_stop_low_speed_pitch_deg'), 28.)], {}, None, False, .8, 60., 0., 0., 'short_stop'),
    'wing takes over': ([(('conversion_support',), SUPPORT), (('surface_motion',), {'rate_deg_s': 230, 'load_ratio': [.04, .18]})], None, None, True, .98, 75., 0., 3., 'auto'),
    'sinking on return': ([(('transition_tuning', 'return_sink_thrust_share'), .7)], None, None, False, .8, 65., -1.5, 0., 'auto'),
    'sinking at full tilt': ([(('transition_tuning', 'sink_tilt_reserve_deg'), 32)], None, None, True, 1.02, 88., -2.6, 0., 'auto'),
    'sinking half way': ([(('transition_tuning', 'sink_tilt_reserve_deg'), None)], None, None, True, .9, 56., -2.6, 0., 'auto'),
    'short stop near the hover': ([(('transition_tuning', 'short_stop_low_speed_pitch_deg'), 34.), (('transition_tuning', 'short_stop_mps2'), 9.)],
                                  None, None, False, .7, 12., 0., 0., 'short_stop'),
    'short stop at walking pace': ([(('transition_tuning', 'short_stop_low_speed_pitch_deg'), 34.), (('transition_tuning', 'short_stop_mps2'), 9.)],
                                   None, None, False, .55, 6., 0., 0., 'short_stop'),
    'lifted by a gust on return': ([], None, None, False, .6, 20., .5, 0., 'nacelle'),
    'lifted hard on return': ([], None, None, False, .6, 20., .7, 0., 'staged'),
    'brisk without a pilot': ([], None, None, False, .8, 60., 0., 0., 'nacelle'),
    'forward with a return rate': ([], {'handling': {'sport': {'return_tilt_rate_factor': 2.1}}}, 'sport', True, .9, 40., 0., 0., 'auto'),
    'back by hand with a return rate': ([], {'handling': {'sport': {'return_tilt_rate_factor': 2.1}}}, 'sport', False, .7, 30., 0., 0., 'auto'),
    'against a strong wind': ([], None, None, False, 1.1, 8., 0., 0., 'auto'),
    'steep by hand': ([], None, 'sport', True, 1.3, 90., -4., 0., 'auto')}


def purpose(name, identifier, plant, seed):
    changes, given, handling, cruise, share, tilt, climb, push, method = PURPOSES[name]
    rng = random.Random(seed)
    model = aircraft(identifier, plant, changes)
    control = controller(model, .4)
    if given is not None:
        control.apply_tuning('given', given)
    craft, answers = Craft(model, rng, control), []
    craft.height = 60.
    craft.put(share*model.profile['full_tilt_mps']*rng.uniform(.97, 1.03), tilt, climb)
    control.transition.select('reverse', method)
    control.cruise = not cruise
    control.update(craft.feedback(), (0., 0., 0., 0.), DT)
    control.tilt, control.cruise, control.handling_mode, control.transition.handling = tilt, cruise, handling, handling or 'normal'
    if name == 'brisk without a pilot':
        control.transition.handling = ('cinema', 'sport', 'sport')[seed]
    elif name == 'back by hand with a return rate':
        control.manual_tilt = tilt + (-6., 6., 0.)[seed]
    elif name == 'against a strong wind':  # nearly standing over the ground, the same air
        wind = (.85, .95, 1.)[seed]*math.hypot(craft.vn, craft.ve)
        craft.wind = (-wind*math.cos(craft.yaw), -wind*math.sin(craft.yaw), 0.)
        craft.vn, craft.ve = craft.vn + craft.wind[0], craft.ve + craft.wind[1]
    elif seed == 2:
        control.manual_tilt = tilt - 4.
    climb_goal = (6., -6., 3.)[seed] if name == 'steep by hand' else 0.
    for step in range(16):
        # The attitude follows at a limited rate: only a long step shows what it aims at.
        control.update(craft.feedback(), (0., 0., climb_goal, 0.), 3. if step in (2, 15) else DT)
        craft.follow(DT)
        craft.vn, craft.ve = craft.vn + push*DT*math.cos(craft.yaw), craft.ve + push*DT*math.sin(craft.yaw)
        craft.surfaces = [at + rng.gauss(0, .1) for at in craft.surfaces]
        answers.append(seen(control, step % 5 == 0))
    return answers


def jumps(seed):
    """Steps whose states have nothing to do with each other: no aircraft flies like this, but every branch is met."""
    rng = random.Random(seed)
    identifier, plant = rng.choice(AIRCRAFT)
    model = aircraft(identifier, plant, changed(rng, identifier, plant))
    control = controller(model, rng.uniform(-3, 3))
    craft, command = Craft(model, rng, control), [0.]*4
    start, full = model.profile['transition_start_mps'], model.profile['full_tilt_mps']
    begin(rng, craft, rng.choice(('hover', 'converting', 'wing', 'returning')))
    answers = []
    for _ in range(rng.randrange(1, 6)):
        for _ in range(rng.randrange(0, 5)):
            pilot(rng, control, craft, command)
        if rng.random() < .85:
            craft.scatter(start, full)
        control.returning_to_hover = control.returning_to_hover or (not control.cruise and rng.random() < .3)
        control.post_conversion_hover = not control.returning_to_hover and rng.random() < .2
        for _ in range(rng.randrange(1, 4)):
            control.update(craft.feedback(), tuple(command), DT)
            answers.append(seen(control))
            craft.follow(DT)
    return answers


def ground(seed):
    """From the last moment in the air until the rotors stand, in wind that turns the aircraft on its wheels."""
    rng = random.Random(seed)
    identifier, plant = rng.choice(AIRCRAFT[1:])
    changes = changed(rng, identifier, plant) + [(('ground_roll_rate_gain_s',), rng.choice((35, 12, 0))), (('ground_wind_heading_gain',), 12),
                                                (('ground_wind_trim',), rng.choice((None, trim(rng), TRIM)))]
    model = aircraft(identifier, plant, changes)
    control = controller(model, rng.uniform(-3, 3))
    if rng.random() < .8:
        control.rollout_trim = rng.choice((None, trim(rng), trim(rng)))
    craft, answers = Craft(model, rng, control), []
    craft.put(rng.gauss(0, 1.5), 0.)
    speed = rng.uniform(0, 16)
    for _ in range(rng.randrange(4, 26)):
        if rng.random() < .3:
            away = rng.choice((rng.uniform(-3.2, 3.2), rng.gauss(0, .25)))
            craft.wind = (-speed*math.cos(craft.yaw + away), -speed*math.sin(craft.yaw + away), rng.choice((0., rng.gauss(0, 1.5))))
            speed = max(0., speed + rng.gauss(0, 3))
        craft.grounded, craft.height = rng.random() < .85, rng.choice((0., rng.uniform(0, .3)))
        craft.vn, craft.ve, craft.vz = rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0, .3)
        craft.roll, craft.pitch = rng.gauss(0, .04), rng.gauss(0, .04)
        craft.yaw += rng.gauss(0, .1)
        craft.rates = [rng.gauss(0, .1) for _ in range(3)]
        state = craft.feedback()
        if rng.random() < .3:  # a gust that nearly lifts it
            fx, fy, fz = state['aero_force']
            state['aero_force'] = fx, fy, fz - craft.weight*rng.uniform(0, 1.1)
        control.update(state, (0., 0., rng.choice((0., 0., 0., 0., 0., -.5, -.5, 1.)), 0.), rng.choice((DT, .3, .6)))
        craft.surfaces = [max(-1., min(1., at)) for at in control.surfaces]
        answers.append(seen(control))
    return answers


# ---- parts of a step, as tests ask them

def parts(seed):
    rng = random.Random(seed)
    identifier, plant = rng.choice(AIRCRAFT)
    model = aircraft(identifier, plant, changed(rng, identifier, plant))
    control = controller(model, rng.uniform(-3, 3))
    craft, command = Craft(model, rng, control), [0.]*4
    start, full = model.profile['transition_start_mps'], model.profile['full_tilt_mps']
    begin(rng, craft, rng.choice(('hover', 'converting', 'wing', 'returning')))
    answers = []
    for _ in range(rng.randrange(1, 5)):
        for _ in range(rng.randrange(0, 4)):
            pilot(rng, control, craft, command)
        craft.scatter(start, full)
        if rng.random() < .3:
            control.tilt = 0.
        control.returning_to_hover = not control.cruise and rng.random() < .5
        control.post_conversion_hover = not control.returning_to_hover and rng.random() < .5
        state = craft.feedback()
        answers.append(control._hover_heading_rate({'tilt_deg': state['tilt_deg'], 'body_air': state['body_air']}, rng.gauss(0, .2)))
        slopes = control._allocation_slopes({'body_air': state['body_air'], 'qbar': state['qbar']})
        answers += [slopes is control.slopes, [tuple(row) for row in slopes]]  # a row is read, whatever holds it
        answers.append(control._tilt_reference(rng.uniform(0, 1), state['forward'], state['velocity'][2], rng.gauss(0, 1), state['aero_force'][2],
                                               *rng.choice(((), (None,), (rng.uniform(0, 90),), (math.inf,)))))
        answers += [control._front_tilt_targets(state, rng.gauss(0, .1*craft.weight), rng.uniform(5, 30), DT), control.nacelles.target, [*control.nacelles.angles]]
        control.targets = [craft.weight/4*rng.uniform(0, 1.5) for _ in range(4)] if rng.random() < .9 else [0.]*4
        if rng.random() < .5:
            control.ground_spool = None
        for _ in range(rng.randrange(1, 4)):
            answers.append(control._ground_thrusts(rng.choice((DT, .7, 3.)), {key: state[key] for key in ('angles', 'velocity', 'aero_force')}))
            answers.append(copy.deepcopy(control.ground_spool))
    return answers


def thresholds(identifier):
    """The nacelle schedule exactly at and beside the values where another rule takes over."""
    model = aircraft(identifier, 'python')
    control, answers, weight = controller(model), [], model.mass*9.80665
    full = model.profile['full_tilt_mps']
    for cruise, manual, assist in ((True, None, 0.), (False, None, 9.), (True, None, 9.), (False, 0, 0.), (False, 12., 9.), (False, 60., 0.), (False, None, 0.)):
        for mode in (None, 'sport'):
            for tilt in (0., 11., math.nextafter(85., 0.), 85., 90.):
                control.cruise, control.manual_tilt, control.wind_tilt_deg, control.handling_mode, control.tilt = cruise, manual, assist, mode, tilt
                for forward, climb, lift in ((full, 0., 1.), (math.nextafter(full, 0.), .5, .3), (1.2*full, .25, .6), (.5*full, .2, 0.)):
                    for sink_limit in (None, 40., 90.):
                        answers.append(control._tilt_reference(min(1., forward/full), forward, 0., climb, -lift*weight, sink_limit))
    return answers


def single_steps(identifier, plant, seed):
    """One step from states that decide between the rules of a conversion, each rule at its threshold, beside it and well beyond it. A step
    as long as three seconds shows the angle that was aimed at, a short one the rate."""
    rng, answers = random.Random(seed), []
    shaped = {'limits': {'conversion_accel_margin_mps2': .1, 'conversion_fold_deg_per_mps2': 9., 'conversion_accel_filter_s': .5, 'tail_lift_compensation': .6}}
    for reserve in (None, 32):
        model = aircraft(identifier, plant, [(('transition_tuning', 'sink_tilt_reserve_deg'), reserve)])
        start, full = model.profile['transition_start_mps'], model.profile['full_tilt_mps']
        for given in (None, shaped):
            for _ in range(60):
                control = controller(model, .4)
                if given is not None:
                    control.apply_tuning('given', given)
                craft = Craft(model, rng, control)
                craft.height = rng.choice((3., 60.))
                tilt, sink = rng.choice((0., 20., 54., 55., 55.5, 65., 70., 84., 90.)), rng.choice((0., .3, .7, 1., 1.2, 2.6, 5.))
                craft.put(rng.choice((0., start + .15*(full - start), start + .1*(full - start), .6*full, full, math.nextafter(full, 0.), 1.2*full)), tilt, -sink)
                control.cruise = rng.random() < .5
                control.update(craft.feedback(), (0., 0., 0., 0.), DT)
                control.tilt, control.cruise = tilt, rng.random() < .65
                control.manual_tilt = rng.choice((None, None, None, None, 0., tilt, 70.))
                control.handling_mode = rng.choice((None, None, None, 'cinema', 'sport'))
                control.transition.handling = control.handling_mode or 'normal'
                control.transition.forward_rate_limit_deg_s = rng.choice((None, None, 2.5))
                craft.vn += rng.choice((0., 0., .1, -.1, 2.))
                command = (0., 0., rng.choice((0., 0., 0., -.4, .5)), rng.choice((0., 0., 9.)))
                for dt in (DT, 3.):
                    control.update(craft.feedback(), command, dt)
                    answers.append(seen(control))
    return answers


def who_may_turn():
    """The heading help of the VDT plant in reversed flow: each thing that switches it off, on its own."""
    crossflow = {'return_slip_deg': [10, 24], 'hover_slip_deg': [26, 51], 'flow_mps': [2.5, 5.5], 'tilt_fade_deg': [39, 55], 'forward_floor_mps': .5,
                 'hover_yaw': {'heading_error_deg': [6, 18], 'clearance_m': [1.5, 3], 'max_tilt_deg': 16}, 'turn_gain_per_s': .8, 'rate_limit_radps': .7}
    answers = []
    for part in (crossflow, crossflow | {'hover_yaw': None}, None):
        control = controller(aircraft('kp2a_v04', 'vdt', [(('rotor_crossflow',), part)]))
        craft = Craft(control.model, random.Random(3), control)
        craft.put(0., 0.)
        craft.height = 2.4
        usual = dict(cruise=False, manual_tilt=None, pilot_pedal=None, handling_mode=None, tilt=0., returning_to_hover=True, post_conversion_hover=False)
        for change in ({}, {'cruise': True}, {'manual_tilt': 0.}, {'pilot_pedal': 0.}, {'handling_mode': 'normal'}, {'tilt': .5}, {'returning_to_hover': False},
                       {'returning_to_hover': False, 'post_conversion_hover': True}, 'grounded', 'tilted', 'fading'):
            for name, value in (usual | (change if isinstance(change, dict) else {})).items():
                setattr(control, name, value)
            for air in ((-4., 3., 0.), (-4., -2.5, .5), (-.5, 2., 0.), (6., 0., 0.), (3., 4., 0.)):
                for heading, height in ((.2, 2.4), (-.25, 1.7), (0., 2.4), (3.4, 2.9), (-6.1, 2.)):
                    control.heading, craft.height = heading, height
                    state = craft.feedback() | {'body_air': air, 'grounded': change == 'grounded', 'tilt_deg': 55. if change == 'tilted' else 47. if change == 'fading' else 0.}
                    answers += [control._hover_heading_rate(state, .1), control._front_tilt_targets(state, 50., 12., DT), control._front_tilt_targets(state, 50., 12., 3.)]
    return answers


def allocate(seed):
    rng = random.Random(seed)
    control = controller(aircraft(*rng.choice(AIRCRAFT)))
    answers = []
    for _ in range(12):
        control.cruise = rng.random() < .15
        columns = [[rng.choice((0., rng.gauss(0, 1), rng.gauss(0, .1))) for _ in range(6)] for _ in range(7)]
        if rng.random() < .5:  # as rotors stand: two pairs that make the same
            lift, roll, pitch = rng.uniform(-.5, -.2), rng.uniform(.5, 2.), rng.uniform(.5, 2.)
            for i, (a, b, c) in enumerate(((-1, 1, 1), (1, -1, 1), (1, 1, -1), (-1, -1, -1))):
                columns[i] = [0., 0., lift, a*roll, b*pitch, c*rng.choice((.05, rng.uniform(0, .1)))]
        for i in rng.sample(range(7), rng.choice((0, 0, 1, 2, 7) if rng.random() < .5 else (0,))):
            columns[i] = [0.]*6
        target = [rng.gauss(0, .6) for _ in range(6)]
        windows = None
        if rng.random() < .6:
            windows = [(rng.uniform(-.8, .8), rng.choice((0., 1e-9, rng.uniform(0, .4), .3))) for _ in range(3)]
            for column, (_, half) in zip(columns[4:], windows):
                column[:] = [half*value for value in column]
        answers.append(control._allocate(columns, target, *(() if windows is None and rng.random() < .5 else (windows,))))
    return answers


# ---- once each

def edges():
    yield 'numbers',
    yield 'idle',
    for identifier, plant in AIRCRAFT:
        yield 'fresh', identifier, plant
    for identifier in ('kp2a_v04', 'kp2c_v21'):
        yield 'refused', identifier
        yield 'bounds', identifier
        yield 'thresholds', identifier
    yield 'who may turn',
    for identifier, plant in AIRCRAFT:
        yield from (('single steps', identifier, plant, seed) for seed in range(6))
    for name in PURPOSES:
        # Only the VDT plant's aircraft can support a conversion with its wing: the others do not say where their coefficients belong.
        yield from (('purpose', name, *AIRCRAFT[index], seed) for index in ((3, 4) if name == 'wing takes over' else (0, 1, 3, 4)) for seed in range(3))
    yield 'missing',


def numbers():
    from engine.simulation.control.simple_flight import vdt_controller as module
    return (list(module.LIMITS.items()), module.GROUND_LOWER_S, module.GROUND_IDLE_S, module.GROUND_LOAD_SHARE, module.GROUND_IDLE_SHARE,
            [module.approach(*values) for values in ((0., 5., 1.), (5., 0., 1.), (1., 1.5, 1.), (3, 4, 1), (2., 2., 0.), (0., 1., -1.), (1., math.nan, 1.))])


def fresh(identifier, plant):
    from engine.simulation.control.simple_flight.vdt_controller import Kp2Controller
    model = aircraft(identifier, plant)
    control, empty = controller(model, .7), Kp2Controller(model, None, 0.)
    assert control.model is model and control.profile is model.profile and empty.law is None
    assert control.rollout_trim is model.profile.get('ground_wind_trim') and control.law.inertia[0] > 0.
    answers = [seen(control), seen(empty), settings(control)]
    for name, given in model.profile['tuning_presets'].items():
        control.apply_tuning(name, given)
        answers += [settings(control), checked(empty, given)]
    control.apply_tuning('ignored', None)
    answers += [settings(control), attempt(setattr, control, 'handling_mode', None)]
    for name, value in (('front_tilts', (3., 4.)), ('surfaces', (.1, .2, .3)), ('targets', [1., 2., 3., 4.]), ('track_wind', (1., 2.)), ('hold_position', (3., 4.)),
                        ('altitude_goal', 12.), ('ground_spool', None), ('along_ref', .5), ('last_climb_speed', None), ('turn_speed_cap', 9.)):
        setattr(control, name, value)
    return answers + [seen(control)]


def idle():
    """Propellers that take no torque cannot turn the aircraft against each other."""
    model = aircraft('kp2a_v04', 'vdt')
    given, model.cp = model.cp, lambda j, pitch=0.: 0.
    try:
        control = controller(model, .4)
        craft = Craft(model, random.Random(5), control)
        craft.put(0., 0.)
        answers = []
        for step in range(10):
            control.update(craft.feedback(), (1., 0., 0., 20.*(step > 4)), DT)
            craft.follow(DT)
            answers.append(seen(control))
        return answers
    finally:
        model.cp = given


def missing():
    """A plant that forgets to say something hears what."""
    answers = []
    for name in ('grounded', 'angles', 'velocity', 'wind', 'forward', 'position', 'height', 'qbar', 'aero_moment', 'surfaces', 'thrust', 'rpm', 'bus_v', 'available_rps'):
        control = controller(aircraft('kp2c_v21', 'python'))
        control.cruise = name != 'position'  # asked for to hover over a place
        state = Craft(control.model, random.Random(3), control).feedback()
        del state[name]
        try:
            answers.append(control.update(state, (0., 0., 0., 0.), DT))
        except KeyError as error:
            answers.append(str(error))
    return answers
