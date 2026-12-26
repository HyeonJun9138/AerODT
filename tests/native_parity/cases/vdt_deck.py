"""engine/runtime/vdt_deck.py: a pilot drives a KP-2 over the deck; after liftoff the solver's axes are turned and shifted."""
import copy
import math


def cases(rng, count):
    yield from edges()
    while True:
        yield rng.choice((taxi, taxi, there_and_back, there_and_back, pressed))(rng)


def run(case):
    from engine.runtime.vdt_deck import DeckFrame
    stand, scales, steps = case
    frame = DeckFrame(stand, scales)
    return [answer(frame, *step) for step in steps]


def answer(frame, what, *arguments):
    if what == 'drive':
        line, heading, limit, *radius = arguments
        frame.drive(line, heading, limit, **({'dock_radius_m': radius[0]} if radius else {}))
        return look(frame), frame.guidance()
    if what == 'set':
        setattr(frame, *arguments)
        return getattr(frame, arguments[0])
    if what in ('locate', 'pose', 'release'):
        state = copy.deepcopy(arguments[0])
        result = getattr(frame, what)(state)
        return state if result is state else result, state
    try:
        result = getattr(frame, what)(*arguments)
    except (ValueError, TypeError) as error:
        return type(error).__name__, str(error)
    if what == 'advance':
        return look(frame), frame.guidance()
    return result, frame.motion, frame.stand


def look(frame):
    return [getattr(frame, name) for name in ('stand', 'speed', 'offset', 'line', 'limit', 'motion', 'travel', 'blocked',
                                              'turning', 'angle')]


def observation(rng):
    """What locate() touches of a runtime's observation, and a little it does not."""
    number = rng.gauss
    wind = dict(ned_mps=(0., 0., 0.), speed_mps=0., from_deg=0.)
    if rng.random() < .8:
        wind = dict(ned_mps=(number(0, 6), number(0, 6), number(0, 1)), speed_mps=rng.uniform(.1, 9), from_deg=rng.uniform(0, 360))
    return dict(time_s=rng.uniform(0, 99), north_m=number(0, 80), east_m=number(0, 80), heading_deg=rng.uniform(0, 360),
                north_mps=number(0, 9), east_mps=number(0, 9),
                sensors=dict(gps=dict(latitude_deg=37.5 + number(0, .01), longitude_deg=127. + number(0, .01),
                                      velocity_ned_mps=[number(0, 9), number(0, 9), number(0, 1)]),
                             magnetometer=dict(heading_deg=rng.uniform(0, 360)),
                             imu=dict(angular_velocity_radps=[number(0, .1), number(0, .1), number(0, .1)])),
                vdt=dict(control=dict(heading_ref_deg=rng.uniform(0, 360)), rates_deg_s=[number(0, 5) for _ in range(3)],
                         wind=wind))


def edges():
    import random
    rng = random.Random(4)
    straight = [(0., 0.), (20., 0.)]
    here = (0., 0., 90.), (110900., 88000.)
    yield *here, [('drive', straight, 90., 2.5), ('advance', 4., 1., 0.), ('advance', 1., -1., 0.), ('advance', 1., 0., -1.)]
    yield *here, [('park',), ('pose', {}), ('drive', straight, 0., 4.), ('park',), ('advance', .04, 0., 1.), ('park',)]
    yield *here, [('drive', [(0., 0.), (1., 0.)], 0., 4., 2.), ('advance', .04, 0., 1.), ('park',), ('advance', .04, 0., 0.),
                  ('park',), ('pose', {}), ('locate', observation(rng)), ('release', observation(rng)),
                  ('pose', observation(rng)), ('locate', observation(rng))]
    for line in ([], [(1., 2.)]):
        yield *here, [('drive', line, 0., 4.)]
    # A corner with two legs at the same distance, a leg of no length, a line that comes back to where it was.
    yield *here, [('drive', [(0., 0.), (10., 0.), (10., 10.)], 0., 4.), ('set', 'stand', (10., 0., 0.)),
                  ('advance', 0., 0., 0.), ('set', 'stand', (12., -2., 0.)), ('advance', 0., 0., 0.),
                  ('set', 'stand', (9., 1., 0.)), ('advance', .04, 1., 1.)]
    yield *here, [('drive', [(0., 0.), (0., 0.), (0., 5.)], 0., 4.), ('advance', .5, 1., 0.), ('advance', .5, 0., 0.)]
    yield *here, [('drive', [(0., 0.), (9., 0.), (0., 0.)], 0., 4.), ('advance', .5, 1., 0.), ('advance', 3., 1., 0.)]
    yield *here, [('drive', straight, 0., 4.), ('set', 'stand', (18., 0., 0.)), ('advance', .01, 0., .001), ('park',)]
    yield *here, [('drive', straight, 0., 4.), ('set', 'stand', (18., 0., 0.)), ('advance', .01, 0., .0011), ('park',),
                  ('set', 'speed', .3), ('advance', -1., 1., 0.), ('advance', .0401, 1., 9.), ('advance', .08, -9., -9.)]
    yield *here, [('to_native', 1, 2), ('to_native', 1., 2., 3., 'x'), ('to_site', 1., -0., None),
                  ('set', 'offset', (500., 500.)), ('release', observation(rng)), ('pose', observation(rng)),
                  ('set', 'offset', (1., 2.)), ('pose', observation(rng)), ('to_native', 1., 2., 3., 4.), ('to_site', 1., 2., 3.)]
    turned, blown = observation(rng), observation(rng)
    turned['heading_deg'] = 90.  # no turn: the wind is left alone
    blown['vdt']['wind'].update(from_deg=365., speed_mps=3.)
    yield *here, [('release', turned), ('locate', observation(rng)), ('locate', blown), ('to_native', 1., 2.)]
    # Looked at before the first drive, before the first step of a drive, and driven on after parking.
    yield *here, [('locate', observation(rng)), ('drive', straight, 0., 4.), ('locate', observation(rng)), ('advance', .5, .3, 1.),
                  ('locate', observation(rng)), ('drive', straight, 0., 4.), ('locate', observation(rng)),
                  ('set', 'stand', (19., 0., 0.)), ('advance', .04, 0., 0.), ('park',), ('advance', .04, 0., 0.)]
    yield *here, [('drive', [(0., 0.), (90., 0.)], 0., 4.), ('advance', 8., 1.4, 0.), ('advance', 8., -1.4, 0.)]
    yield from last_bits()
    for bad in (math.nan, math.inf, -math.inf):
        yield *here, [('drive', straight, 0., 4.), ('advance', .04, bad, 0.), ('advance', .04, 0., bad)]
        yield *here, [('drive', straight, 0., 4.), ('advance', bad, 0., 0.)]


def last_bits():
    """Positions, a steering and a time where the last bit of a limit or of a distance decides (found by search)."""
    here = (0., 0., 0.), (110900., 88000.)
    corner, straight, away = [(-10., 0.), (0., 0.), (0., 10.)], [(0., 0.), (20., 0.)], [(0., 0.), (0., 20.)]
    at = lambda line, north, east: (*here, [('drive', line, 0., 4.), ('set', 'stand', (north, east, 0.)), ('advance', .04, 0., 0.)])
    for north, east in ((1.5, 0.), (1.246, .835155075420128), (.868, 1.2233462306313778)):  # 1.5 m before the corner
        yield at(corner, -north, -east)
    for north, east in ((2.554, 1.5738754715669223), (.832, 2.882321286740949), (.854, 2.8758796915031057)):  # 3 m from the end
        yield at(away, north, -east)
    yield at(straight, 5., math.nextafter(3., 4.))
    for north in (1.25e-5, 1.2498e-5):  # beside a leg shorter than the least length that is divided by
        yield at([(0., 0.), (2e-5, 0.), (2e-5, 1.), (5., 1.)], north, 0.)
    yield *here, [('drive', straight, 0., 4.), ('advance', .28, 1., .5), ('advance', .56, 1., math.nextafter(.001, 1.))]


def way(rng, start):
    line = [start]
    heading = rng.uniform(0, 360)
    for _ in range(rng.randrange(1, 6)):
        heading += rng.choice((0., 90., -90., rng.gauss(0, 60)))
        length, (north, east) = rng.choice((rng.uniform(.5, 40), rng.uniform(.5, 5))), line[-1]
        line.append((north + length*math.cos(math.radians(heading)), east + length*math.sin(math.radians(heading))))
    return line


def scales(rng):
    return 111320. - rng.uniform(0, 500), 111320.*math.cos(math.radians(rng.uniform(33, 39)))


def taxi(rng):
    """A pilot who heads for the next corner, more or less."""
    line = way(rng, (rng.gauss(0, 50), rng.gauss(0, 50)))
    first = math.degrees(math.atan2(line[1][1] - line[0][1], line[1][0] - line[0][0]))
    actions = [('drive', line, first + rng.gauss(0, 20), rng.choice((4., 2.5, 3.25)), rng.uniform(1, 5))]
    for _ in range(rng.randrange(1, 40)):
        actions.append(('advance', rng.choice((.04, .2, .5, 1., rng.uniform(0, 2))),
                        rng.choice((1., 1., 0., rng.uniform(-1.3, 1.3))), rng.choice((0., 0., rng.uniform(-1.2, 1.2)))))
        if rng.random() < .04:
            actions.append(('locate', observation(rng)))
    if rng.random() < .5:
        end = line[-1]
        actions += [('set', 'stand', (end[0] + rng.gauss(0, 1), end[1] + rng.gauss(0, 1), rng.uniform(0, 360))),
                    ('set', 'speed', rng.choice((0., 0., .2))), ('advance', .04, 0., 0.), ('park',), ('pose', {}),
                    ('locate', observation(rng))]
    return (*line[0], first), scales(rng), actions


def there_and_back(rng):
    stand, scale, actions = taxi(rng)
    actions += [('release', observation(rng))]
    actions += [('locate', observation(rng)) for _ in range(rng.randrange(1, 5))]
    actions += [('pose', observation(rng)), ('to_native', rng.gauss(0, 9), rng.gauss(0, 9), rng.gauss(0, 1), rng.gauss(0, 20)),
                ('to_site', rng.gauss(0, 9), rng.gauss(0, 9), rng.gauss(0, 1))]
    if rng.random() < .5:
        actions += taxi(rng)[2]
    return stand, scale, actions


def pressed(rng):
    """Whole and equal numbers, where ties are."""
    line = [(float(rng.randrange(-4, 5)), float(rng.randrange(-4, 5))) for _ in range(rng.randrange(2, 6))]
    actions = [('drive', line, 90.*rng.randrange(-1, 5), 4., 2.)]
    for _ in range(12):
        actions.append(('advance', rng.choice((.04, .08, .5)), rng.choice((-1, 0, 1)), rng.choice((-1, 0, 0, 1))))
        if rng.random() < .4:
            actions.append(('set', 'stand', (float(rng.randrange(-6, 7)), float(rng.randrange(-6, 7)), 90.*rng.randrange(4))))
    return (0., 0., 0.), (1., 1.), actions
