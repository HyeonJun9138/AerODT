"""engine/contracts/pilot_vehicle.py: the command a pilot gives its aircraft, by hand, by the guidance or by an assistant."""
import math

STRICT_NUMBERS = True  # the command is logged as JSON
FIELDS = ('command_id', 'pilot_id', 'vehicle_id', 'source', 'sequence', 'issued_at_s', 'expires_at_s', 'throttle', 'roll', 'pitch', 'yaw',
          'flight_mode', 'flight_id', 'guidance', 'schema_version')
USUAL = dict(command_id='run-1:pilot-command:7', pilot_id='manual-pilot', vehicle_id='UAM0007', source='manual', sequence=7, issued_at_s=100, expires_at_s=100.25,
             throttle=.4, roll=0, pitch=0, yaw=0, flight_mode='multirotor')
NUMBERS = ('issued_at_s', 'expires_at_s', 'throttle', 'roll', 'pitch', 'yaw')
NOT_FINITE = (math.nan, math.inf, -math.inf)
NO_NUMBER = (None, 'x', '0.5', [], True, ' 1 ', '')


def cases(rng, count):
    yield 'PilotVehicleCommand', USUAL
    for name in ('command_id', 'pilot_id', 'vehicle_id'):
        yield from (('PilotVehicleCommand', dict(USUAL, **{name: value})) for value in ('', None, '항공기 1'))
    for name, values in (('source', ('automatic', 'assisted', 'Manual', '', None, 5)), ('flight_mode', ('fixed_wing', 'hover', '', None, 1)),
                         ('sequence', (1, 0, -1, True, False, 1.5, 2., '3', None, 2**53+1)), ('schema_version', (1, 2, 0, None, '1')),
                         ('flight_id', ('F-001', '', None)), ('guidance', (None, (90, -200, 55), (-0., 0, 0), (725.5, 1, 1e3)))):
        yield from (('PilotVehicleCommand', dict(USUAL, **{name: value})) for value in values)
    for name in NUMBERS:
        edges = (0, 1, -1, 1.0000001, -1.0000001, -0., 99.999, 100.25, 1e300)
        yield from (('PilotVehicleCommand', dict(USUAL, **{name: value})) for value in (*NOT_FINITE, *NO_NUMBER, *edges))
    for first, second in zip(NUMBERS, NUMBERS[1:]):  # two faults: the first one counts
        for one in (math.nan, 'x', 5.):
            yield from (('PilotVehicleCommand', dict(USUAL, **{first: one, second: other})) for other in (math.inf, None, -9.))
    yield 'PilotVehicleCommand', dict(USUAL, source='x', throttle='y', command_id='', sequence=0)
    yield from (('PilotVehicleCommand', dict(USUAL, expires_at_s=value)) for value in (100, 101, '101'))
    for at in range(3):
        for value in (*NOT_FINITE, *NO_NUMBER, 360, -1e-20, 359.9999999, 720., -90, 1e17, -0.):
            goal = [10., -100., 30.]
            goal[at] = value
            yield 'PilotGuidanceGoal', goal
    for goal in ([math.nan, 'x', -1], [1, 'x', math.nan], ['x', math.nan, 1], [1, 2, -1e-300]):
        yield 'PilotGuidanceGoal', goal
    message = dict(USUAL, message_type='pilot_vehicle_command', direction='pilot_to_runtime')
    for change in ({}, {'message_type': 'pilot_psu_request'}, {'direction': 'runtime_to_pilot'}, {'message_type': None}, {'message_type': 'x', 'direction': 'y'},
                   {'guidance': {'heading_deg': 370, 'down_m': -5, 'speed_mps': 3}}, {'guidance': {'heading_deg': 1, 'down_m': 2, 'speed_mps': -3}}, {'guidance': {}},
                   {'guidance': {'heading_deg': 1, 'down_m': 2}}, {'unknown': 1}, {'guidance': None}, {'guidance': (90, -5, 3)},
                   {'throttle': 2, 'guidance': {'heading_deg': 'x', 'down_m': 2, 'speed_mps': 3}}):
        yield 'message', dict(message, **change)
    yield from (('message', {key: value for key, value in message.items() if key != name}) for name in message)
    yield 'message', []
    while True:
        chance = rng.random()
        if chance < .3:
            yield 'PilotGuidanceGoal', [rng.uniform(-900, 900), rng.uniform(-2000, 200), rng.uniform(-2, 90)]
            continue
        command = dict(USUAL, source=rng.choice(('manual', 'automatic', 'assisted')), sequence=rng.randrange(1, 10**6), throttle=rng.uniform(-.05, 1.05),
                       flight_mode=rng.choice(('multirotor', 'fixed_wing')), **{name: rng.uniform(-1.02, 1.02) for name in ('roll', 'pitch', 'yaw')})
        command['issued_at_s'] = rng.uniform(0, 1e5)
        command['expires_at_s'] = command['issued_at_s']+rng.choice((.25, .5, 0., -.1))
        command['flight_id'] = rng.choice((None, 'F-001', '서울-1'))
        goal = [rng.uniform(-400, 400), rng.uniform(-900, 0), rng.uniform(0, 80)]
        if rng.random() < .5:
            yield 'message', dict(command, guidance=rng.choice((None, dict(zip(('heading_deg', 'down_m', 'speed_mps'), goal)))))
        else:
            yield 'PilotVehicleCommand', dict(command, guidance=rng.choice((None, tuple(goal))))


def run(case):
    from engine.contracts import pilot_vehicle
    name, given = case

    def unchangeable(value, field):
        try:
            setattr(value, field, 0.)
        except AttributeError:
            return
        raise AssertionError('what a pilot has given cannot be changed')

    if name == 'PilotGuidanceGoal':
        goal = pilot_vehicle.PilotGuidanceGoal(*given)
        assert goal == pilot_vehicle.PilotGuidanceGoal(**goal.as_dict()) == pilot_vehicle.PilotGuidanceGoal.from_dict(goal.as_dict())
        assert goal != pilot_vehicle.PilotGuidanceGoal(goal.heading_deg, goal.down_m, goal.speed_mps+1)
        unchangeable(goal, 'heading_deg')
        return goal.as_dict(), goal.heading_deg, goal.down_m, goal.speed_mps
    if name == 'message':
        if isinstance(given, dict) and isinstance(given.get('guidance'), tuple):  # a goal that is one already
            given = dict(given, guidance=pilot_vehicle.PilotGuidanceGoal(*given['guidance']))
        try:
            command = pilot_vehicle.PilotVehicleCommand.from_dict(given)
        except TypeError as error:  # a name too many or too few: the words are the compiler's or Python's
            return 'TypeError' if 'argument' in str(error) and 'float()' not in str(error) else (type(error).__name__, str(error))
    else:
        guidance = given.get('guidance')
        command = pilot_vehicle.PilotVehicleCommand(**dict(given, guidance=pilot_vehicle.PilotGuidanceGoal(*guidance) if guidance else None))
    record = command.as_dict()
    assert command == pilot_vehicle.PilotVehicleCommand.from_dict(record)
    assert command != pilot_vehicle.PilotVehicleCommand.from_dict(dict(record, sequence=record['sequence']+1))
    fields = [getattr(command, field) for field in FIELDS if field != 'guidance']
    unchangeable(command, 'roll')
    return record, fields, command.guidance and command.guidance.as_dict()
