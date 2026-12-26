"""models/passenger_boarding.py: passengers and ground crew walking over a vertiport's deck.

Real calls: captured/passenger_boarding (every kind of `prepare` of a flown day) and captured/passenger_boarding_crew
(what the ground crew's display asks for). The made ones carry their own decks, doors and taxi legs, so that the
recorded answers do not move when an asset record does.
"""
import copy
import math

STRICT_NUMBERS = True  # the records go to the browser as JSON: their text stays the same, 0 and 0.0 too

LOUNGE_AT, LOUNGE_SIZE = (2.05, 1.6), (9.6, 5.2)
ROLES = ('stair', 'marshaller', 'charger')


# ---------------------------------------------------------------------------------------------------- the inputs
def beside(rng, limit):
    """A number at a limit, next to it by the last bit, or off it by less than a thousandth or by half."""
    return rng.choice((limit, limit, math.nextafter(limit, 1.), math.nextafter(limit, 0.), limit * 1.0004, limit * .9996, limit * 1.5, limit * .5))


def turned(point, degrees):
    angle = math.radians(degrees)
    x, y = point
    return x * math.cos(angle) + y * math.sin(angle), -x * math.sin(angle) + y * math.cos(angle)


def made_deck(rng):
    """A deck as the layout generator makes them, and where its aircraft leave the stands. All in layout metres."""
    heading = rng.choice((0., 0., 37., 90., -135., rng.uniform(-180., 360.)))
    count, pitch = rng.choice((1, 2, 3, 3, 4, 6, 8, 10, 12)), rng.uniform(19., 27.)
    pattern = rng.choice(('row', 'row', 'rows', 'ring', 'ring', 'loose'))
    stands = []
    for index in range(count):
        if pattern == 'row':
            gate, away = ((index - count / 2) * pitch, 0.), (0., 1.)
        elif pattern == 'rows':
            gate, away = ((index // 2 - count / 4) * pitch, -24. if index % 2 else 24.), (0., -1. if index % 2 else 1.)
        elif pattern == 'ring':
            angle = 2 * math.pi * index / count
            reach, away = max(14., count * pitch / 5.5), (math.sin(angle), math.cos(angle))
            gate = (reach * away[0], reach * away[1])
        else:
            angle = rng.uniform(0., 2 * math.pi)
            gate, away = (rng.uniform(-45., 45.), rng.uniform(-45., 45.)), (math.sin(angle), math.cos(angle))
        stands.append((gate, away))

    def place(point):
        return [round(value, 3) for value in turned(point, heading)]

    layout = {'frame': {'latitude': round(37.5 + rng.uniform(-.1, .1), 7), 'longitude': round(127. + rng.uniform(-.1, .1), 7),
                        'altitude_m': 20., 'heading_deg': heading},
              'gates': [], 'chargers': [], 'boarding_points': []}
    reach_x, reach_y, exits = [], [], {}
    for index, (gate, away) in enumerate(stands):
        beside, name = (-away[1], away[0]), f'G{index + 1}'
        gap = rng.uniform(12.5, 15.)
        charger = (gate[0] + away[0] * gap, gate[1] + away[1] * gap)
        core = (charger[0] + beside[0] * 5.24, charger[1] + beside[1] * 5.24)
        layout['gates'].append({'id': name, 'marking': str(index + 1), 'center_m': place(gate),
                                'radius_m': rng.choice((9.6, 9.6, 9.6, 7., 12., 16., 2.5, 0., None))})
        layout['chargers'].append({'id': f'C{index + 1}', 'gate': name, 'center_m': place(charger), 'radius_m': 2.24})
        corner = (core[0] - beside[0] * LOUNGE_AT[0] - away[0] * LOUNGE_AT[1], core[1] - beside[1] * LOUNGE_AT[0] - away[1] * LOUNGE_AT[1])

        def at(along, depth):
            return corner[0] + beside[0] * along + away[0] * depth, corner[1] + beside[1] * along + away[1] * depth

        wide = abs(beside[0]) >= abs(beside[1])
        point = {'id': f'B{index + 1}', 'gate': name, 'charger': f'C{index + 1}', 'center_m': place(core),
                 'size_m': [3.6, 2.6] if wide else [2.6, 3.6], 'height_m': 2.8, 'along': 'x' if wide else 'y'}
        if rng.random() < .85:
            point['lounge'] = {
                'center_m': place(at(4.8, 2.6)), 'size_m': list(LOUNGE_SIZE), 'height_m': 3.6, 'bearing_deg': round(heading % 360., 3),
                'corners_m': [place(at(*p)) for p in ((0, 0), (9.6, 0), (9.6, 5.2), (0, 5.2))],
                'door_m': place(at(6.2, 0)), 'door_width_m': 1.8, 'outside_m': place(at(6.2, -.5)),
                'aisle_m': [place(at(*p)) for p in ((6.2, .9), (5., 3.55), (3.4, 3.55))],
                'stair_m': {'top': place(at(3.4, 3.2)), 'bottom': place(at(3.4, .55)), 'drop_m': rng.choice((1.9, 1.9, 2))},
                'lift_m': {'inside': place(at(1.15, 2.35)), 'door': place(at(1.15, 3.45))},
                'lift_way_m': [place(at(*p)) for p in ((1.15, 3.45), (3.4, 3.8), (5.4, 3.65))],
                'queue_m': [place(at(6.2 + .75 * (k // 4), 1. + .8 * (k % 4))) for k in range(8)],
                'queue_bearing_deg': round(rng.uniform(0., 360.), 3),
                'seats_m': [[*place(at(2.9 + .62 * k, 4.55)), 90.] for k in range(3)],
                'crew_m': {'spots': [place(at(*p)) for p in ((7.95, 1.35), (7.95, 2.15), (7.95, 2.95))],
                           'way': [place(at(*p)) for p in ((7.6, .85), (6.75, .45), (6.75, -.5))],
                           'bearing_deg': round(rng.uniform(0., 360.), 3)}}
            if rng.random() < .15:  # a lift right behind the door: sooner gone than down the stair
                point['lounge']['lift_m'] = {'inside': place(at(7.2, 1.2)), 'door': place(at(6.6, 1.1))}
                point['lounge']['lift_way_m'] = [place(at(6.6, 1.1))]
            for part in ('crew_m', 'lift_m'):  # a layout stored before there were such things
                if rng.random() < .07:
                    point['lounge'][part] = {}
                elif rng.random() < .07:
                    del point['lounge'][part]
        elif rng.random() < .3:
            point['lounge'] = None
        layout['boarding_points'].append(point)
        reach_x += [gate[0] - 9.6, gate[0] + 9.6, *(at(a, d)[0] for a in (0, 9.6) for d in (-1, 5.2))]
        reach_y += [gate[1] - 9.6, gate[1] + 9.6, *(at(a, d)[1] for a in (0, 9.6) for d in (-1, 5.2))]
        side = rng.gauss(0., .15)
        exits[name] = gate, (-away[0] + beside[0] * side, -away[1] + beside[1] * side)
    room = rng.choice((1., 2.5, 5., 9.))
    x, X, y, Y = min(reach_x) - room, max(reach_x) + room, min(reach_y) - room, max(reach_y) + room
    outline = [(x, y), (X, y), (X, Y), (x, Y)]
    if pattern == 'ring' and rng.random() < .5:
        radius = max(math.hypot(a, b) for a in (x, X) for b in (y, Y))
        outline = [(radius * math.cos(k * math.pi / 12), radius * math.sin(k * math.pi / 12)) for k in range(24)]
    layout['platform'] = {'corners_m': [place(p) for p in outline], 'height_m': 20.}
    return layout, exits


def geographic(layout, point, digits=None):
    frame = layout['frame']
    east, north = turned(point, frame.get('heading_deg', 0))
    found = (frame['longitude'] + east / (111320 * math.cos(math.radians(frame['latitude']))), frame['latitude'] + north / 111320)
    return [round(value, digits) for value in found] if digits else list(found)


KP2A = {'forward_m': .5780836350915965, 'right_m': .7481082336479485, 'height_m': 1.0065456234536034,
        'cabin_path': {'floor_height_m': .8691657478200712, 'walk_height_m': 1.15, 'walk_width_m': .42,
                       'entry_waypoints_m': [[.5780836350915965, .6800983942254077, 1.0065456234536034],
                                             [.8433220088395056, .6800983942254077, 1.0065456234536034],
                                             [.8433220088395056, .37813470718932674, 1.0065456234536034],
                                             [.8433220088395056, .24483542192114677, .8691657478200712]],
                       'seat_approaches_m': [[1.3329928526817991, -.3794949039777776], [1.3329928526817991, .3794949039777776],
                                             [.6460934745141373, -.3794949039777776], [.6460934745141373, .3794949039777776]],
                       'boarding': {'version': 1, 'run_m': 1.68, 'treads': 6, 'step_s': .51, 'aisle_mps': .62, 'seat_s': 1.55, 'seat_top_m': .269863,
                                    'seats': [{'figure': 'person_02', 'forward_m': 1.670246, 'right_m': -.379495, 'facing_deg': 180},
                                              {'figure': 'person_05', 'forward_m': 1.670246, 'right_m': .379495, 'facing_deg': 180},
                                              {'figure': 'person_01', 'forward_m': .30884, 'right_m': -.379495, 'facing_deg': 0},
                                              {'figure': 'person_07', 'forward_m': .30884, 'right_m': .379495, 'facing_deg': 0}]}},
        'ground_footprint': {'pieces': [[[-3.016, -.054], [.177, -1.228], [.349, -1.228], [2.752, -.817], [3.375, -.55], [3.661, -.308],
                                         [3.619, .295], [3.294, .605], [2.942, .711], [.365, 1.228], [.177, 1.228], [-2.866, .095]]]}}
DUCTED = {'forward_m': -.10340830342058678, 'right_m': 1.645015085394359, 'height_m': 1.0754463555741025,
          'cabin_path': {'floor_height_m': 1.0857871859161612, 'walk_height_m': 1.6, 'walk_width_m': .43,
                         'seat_approaches_m': [[.11818091819495634, -.658119988198163], [.11818091819495634, .658119988198163]]},
          'ground_footprint': {
              'pieces': [[[-3.776, -.649], [-3.573, -1.11], [-2.309, -1.84], [2.226, -2.816], [3.849, -2.795], [4.57, -.7], [4.621, .375],
                          [4.4, 3.28], [4.047, 3.284], [-2.311, 1.822], [-3.524, 1.196], [-3.776, .683]],
                         [[1.322, -3.817], [1.425, -4.604], [1.636, -4.97], [1.951, -5.23], [3.353, -5.374], [3.76, -5.367], [4.371, -4.799],
                          [4.374, -4.44], [2.163, -2.53], [1.803, -2.533], [1.595, -2.737], [1.331, -3.3]],
                         [[1.441, 3.041], [1.648, 2.684], [1.956, 2.43], [2.364, 2.427], [4.514, 4.066], [4.513, 4.425], [4.259, 4.988],
                          [3.647, 5.401], [2.568, 5.459], [2.31, 5.408], [1.64, 4.994], [1.331, 4.324]],
                         [[3.522, -2.782], [3.972, -3.232], [4.322, -3.232], [4.322, -2.882], [4.272, -2.782], [3.922, -2.432], [3.522, -2.432]]],
              'skids_m': [[-2.549, -2.341, 3.817, -2.121], [-2.549, 2.121, 3.817, 2.341]]}}
OUTSIDE = {'boarding_access': 'exterior_only', 'forward_m': 1.6, 'right_m': 1.011668441772461, 'height_m': .81,
           'ground_footprint': {'pieces': [[[-4.241, -.194], [-4.191, -1.644], [-3.341, -1.644], [-3.191, -.144], [-3.191, .206], [-3.341, 1.656],
                                            [-4.141, 1.656], [-4.191, 1.606], [-4.241, .206]],
                                           [[-3.484, -.196], [.305, -5.037], [.708, -5.087], [1.565, -5.087], [1.616, -5.037], [4.402, -.247],
                                            [4.402, .259], [1.616, 5.049], [1.212, 5.099], [.406, 5.049], [.355, 4.999], [-3.484, .208]]]}}
ONE_SEAT = {'boarding_access': 'exterior_only', 'forward_m': .18, 'right_m': .7248, 'height_m': .62,
            'cabin_path': {'floor_height_m': .52, 'seat_approaches_m': [[.1, .33]]}, 'ground_footprint': {'pieces': []}}


def made_door(rng):
    door = copy.deepcopy(rng.choice((KP2A, KP2A, KP2A, DUCTED, DUCTED, OUTSIDE, ONE_SEAT, {}, {'walk_visible': False}, None)))
    if not door or 'forward_m' not in door:
        return door
    pieces, cabin = door['ground_footprint'].get('pieces', []), door.get('cabin_path')
    change = rng.randrange(22)
    if change == 0:
        del door['ground_footprint']
    elif change == 1:  # a wall all round the aircraft: no way to its door
        pieces += [[[-9., -9.], [9., -9.], [9., -8.5], [-9., -8.5]], [[-9., 8.5], [9., 8.5], [9., 9.], [-9., 9.]],
                   [[-9., -9.], [-8.5, -9.], [-8.5, 9.], [-9., 9.]], [[8.5, -9.], [9., -9.], [9., 9.], [8.5, 9.]]]
    elif change == 2:
        pieces += [[[-4., 0.], [-5., 0.]], [[-4., 1.], [-5., 2.], [-4., 3.]], []]  # two that are no area, one drawn clockwise
    elif change == 3:
        pieces += [[[f + rng.uniform(-9, 9), r + rng.uniform(-9, 9)] for f, r in ((0., 0.), (.6, 0.), (.6, .6), (0., .6))] for _ in range(9)]
    elif change == 4:
        door['walk_visible'] = rng.choice((False, True, None))
    elif change == 5:
        door['forward_m'], door['right_m'], door['height_m'] = rng.uniform(-3, 4), rng.uniform(.2, 3), rng.uniform(0, 2)
    elif change == 6:
        del door[rng.choice(('forward_m', 'right_m', 'height_m'))]
    elif change == 7:
        door['boarding_access'] = rng.choice(('exterior_only', 'cabin'))
    elif cabin and change == 8:
        cabin['seat_approaches_m'] = [[rng.uniform(-2, 3), rng.uniform(-1, 1)] for _ in range(rng.randrange(0, 9))]
        if rng.random() < .5:
            cabin['entry_waypoints_m'] = [[rng.uniform(-2, 3), rng.uniform(0, 1), rng.uniform(0, 1.5)] for _ in range(rng.randrange(0, 4))]
    elif cabin and change == 9:
        cabin.pop(rng.choice(('walk_height_m', 'walk_width_m', 'entry_waypoints_m', 'boarding', 'seat_approaches_m')), None)
    elif cabin and 'boarding' in cabin and change == 10:
        cabin['boarding']['version'] = 2
    elif cabin and 'boarding' in cabin and change in (11, 12):
        motion = cabin['boarding']
        motion.update(run_m=rng.uniform(.8, 2.6), treads=rng.randrange(1, 9), step_s=rng.uniform(.3, .8), aisle_mps=rng.uniform(.3, 1.4),
                      seat_s=rng.uniform(.5, 4.))
        for _ in range(rng.randrange(0, 5)):
            motion['seats'].append({'figure': 'person_03', 'forward_m': rng.uniform(-2, 2), 'right_m': rng.uniform(-1, 1), 'facing_deg': 90})
            cabin['seat_approaches_m'].append([rng.uniform(-2, 3), rng.uniform(-1, 1)])
    elif cabin and change == 13 and cabin.get('entry_waypoints_m'):
        cabin['entry_waypoints_m'].append(list(cabin['entry_waypoints_m'][-1]))  # a step of no length is left out
    elif change == 14:  # something ahead of the stair and behind it on both sides: nowhere for the stair hand to stand
        run = cabin['boarding']['run_m'] if cabin and 'boarding' in cabin else 1.3
        ahead, out = door['forward_m'], door['right_m'] + run
        door['ground_footprint'] = {'pieces': [
            [[ahead + f, side * (out + r)] for f, r in ((low, -.4), (low + 1.9, -.4), (low + 1.9, 1.4), (low, 1.4))]
            for low in (.9, -2.8) for side in (1, -1)]}
    elif change == 15:  # a corner given twice, a piece of no size, one with a tip as sharp as a needle
        pieces += [[[-4., 5.], [-4., 5.], [-6., 5.], [-6., 7.]], [[-5., 0.]] * 3, [[-3., -6.], [-8., -6.1], [-8., -5.9]]]
    elif cabin and change == 16:  # steps so short that they are left out, or only just not
        ahead, out, _ = cabin.get('entry_waypoints_m', [[door['forward_m'], door['right_m'], 0.]])[-1]
        cabin['entry_waypoints_m'] = [*cabin.get('entry_waypoints_m', []), [ahead, out, 0.], [ahead, out, beside(rng, 1e-6)]]
    elif cabin and change == 17:  # hardly any way inside: nobody waits for the one before, all set off at the usual distance
        door['right_m'], cabin['floor_height_m'], cabin['entry_waypoints_m'] = .1, door['height_m'], []
        cabin['seat_approaches_m'] = [[door['forward_m'], rng.uniform(-.1, .1)] for _ in range(9)]
        if 'boarding' in cabin:
            cabin['boarding'].update(treads=1, step_s=.2, seat_s=.1, seats=cabin['boarding']['seats'][:1] * 9)
    elif change == 18:  # small square things round the aircraft, drawn either way
        for _ in range(9):
            f, r = rng.uniform(-9, 9), rng.uniform(-9, 9)
            pieces.append([[f, r], [f + .6, r], [f + .6, r + .6], [f, r + .6]][::rng.choice((1, -1))])
    return door


def made_leg(rng, layout, gate, leave, alighting):
    path = [[*geographic(layout, (gate[0] + leave[0] * m, gate[1] + leave[1] * m), rng.choice((7, 9))), 20., rng.choice(('deck:VP001', 'deck:VP001', None))]
            for m in (0., rng.uniform(.5, 4.), 12., 30.)[:rng.choice((2, 3, 4))]]
    start = rng.choice((0., 0., rng.uniform(0., 200.)))
    leg = {'stage': 'gate_in' if alighting else 'gate_out', 'path': path[::-1] if alighting else path,
           'duration_s': round(start + rng.uniform(0., 90.), 1)}
    if not alighting or rng.random() < .5:
        leg['ground_motion'] = {'times_s': [start + 1.25 * k for k in range(rng.randrange(1, 12))], 'headings_deg': [0.]}
    return leg


def drop(rng, record, *paths):
    """Take one of the named fields out of a copy of a record."""
    record, path = copy.deepcopy(record), rng.choice(paths).split('.')
    holder = record
    for key in path[:-1]:
        holder = holder[int(key)] if isinstance(holder, list) else holder.get(key)
        if not holder:
            return record
    holder.pop(int(path[-1]) if isinstance(holder, list) else path[-1], *(() if isinstance(holder, list) else (None,)))
    return record


def not_turned(rng, layout):
    """A deck that is not turned need not say so."""
    if layout.get('frame', {}).get('heading_deg') == 0 and rng.random() < .3:
        del layout['frame']['heading_deg']
    return layout


def door_of_room(layout, at):
    """Where the walk to a stand begins, in the deck's axes."""
    point = layout['boarding_points'][at]
    return turned((point.get('lounge') or {}).get('outside_m', point['center_m']), -layout['frame']['heading_deg'])


def put_in_the_way(rng, layout, at, centre):
    """Cabinets, shelters and rooms between a stand's room and its aircraft: the walks go round their corners."""
    heading, door = layout['frame']['heading_deg'], door_of_room(layout, at)
    for index in range(rng.randrange(1, 5)):
        along = rng.choice((rng.uniform(.2, .9), rng.uniform(.6, 1.1)))
        x, y = (door[k] + (centre[k] - door[k]) * along + rng.uniform(-1.5, 1.5) for k in (0, 1))
        spot, kind = [round(value, 3) for value in turned((x, y), heading)], rng.randrange(3)
        if kind == 0:
            layout['chargers'].append({'id': f'C9{index}', 'gate': 'G99', 'radius_m': rng.uniform(.1, 1.2), 'center_m': spot})
            continue
        w, h = rng.uniform(.4, 3.), rng.uniform(.4, 3.)
        layout['boarding_points'].append({'id': f'B9{index}', 'gate': 'G99', 'center_m': spot, 'size_m': [w, h]})
        if kind == 2:
            layout['boarding_points'][-1]['lounge'] = {'corners_m': [
                list(turned(p, heading)) for p in ((x - w / 2, y - h / 2), (x + w / 2, y - h / 2), (x + w / 2, y + h / 2), (x - w / 2, y + h / 2))]}


def end_the_deck(rng, layout, at, centre, leave):
    """The deck ends right behind the door of the room, or right beside the aircraft."""
    heading, door, axis = layout['frame']['heading_deg'], door_of_room(layout, at), rng.randrange(2)
    xs, ys = zip(*(turned(p, -heading) for p in layout['platform']['corners_m']))
    sides, outward = [min(xs), min(ys), max(xs), max(ys)], 1 if door[axis] > centre[axis] else -1
    if rng.random() < .5:
        edge = door[axis] + outward * rng.choice((.4, .4, .4002, .3998, .1, .7))
    else:
        outward = -outward
        edge = centre[axis] + leave[axis] * rng.uniform(-4., 4.) + outward * rng.uniform(0., 4.)
    sides[axis + (2 if outward > 0 else 0)] = edge
    x, y, X, Y = sides
    layout['platform']['corners_m'] = [list(turned(p, heading)) for p in ((x, y), (X, y), (X, Y), (x, Y))]


def stand_by_the_stair(rng, layout, at, centre, leave, count, named):
    """Cabinets where the stair hand would stand, or something between the stair and the spot people turn to it from:
    a cabinet, or a piece of the aircraft. Only for an aircraft that faces as its taxi path does."""
    named.pop('parked_heading', None)
    named.pop('stand_position', None)
    door, heading = copy.deepcopy(named.get('door')) or {}, layout['frame']['heading_deg']
    forward = tuple(-value for value in leave) if named.get('alighting') else leave
    right, room = (forward[1], -forward[0]), turned(layout['boarding_points'][at]['center_m'], -heading)
    side = 1 if sum((room[k] - centre[k]) * right[k] for k in (0, 1)) >= 0 else -1
    motion = (door.get('cabin_path') or {}).get('boarding')
    run = motion['run_m'] if motion and motion.get('version') == 1 and len(motion['seats']) >= count else 1.3
    out, ahead = door.get('right_m', 1.1) + run, door.get('forward_m', .3)

    def cabinet(along, beyond, radius):
        spot = (centre[k] + forward[k] * (ahead + along) + right[k] * side * (out + beyond) for k in (0, 1))
        layout['chargers'].append({'id': 'C98', 'gate': 'G98', 'radius_m': radius, 'center_m': list(turned(tuple(spot), heading))})
    kind = rng.randrange(5)
    if kind < 3:
        for along in rng.choice(((1.3,), (1.3, -1.3), (1.3, -1.3), (1.3, -1.3, 2.2), (1.3, -1.3, 2.2), (1.3, -1.3, 2.2, -2.2))):
            cabinet(along, .5, .02)
    elif kind == 3:
        cabinet(0., *rng.choice(((.46, 0.), (.92, .1), (1.3, 0.))))
    elif door:
        pieces = door.setdefault('ground_footprint', {}).setdefault('pieces', [])
        r = side * (out + .46)
        pieces.append([[ahead - .02, r - .02], [ahead + .02, r - .02], [ahead + .02, r + .02], [ahead - .02, r + .02]])
        named['door'] = door


def made_prepare(rng):
    layout, exits = made_deck(rng)
    gate, count, alighting, door = rng.choice(list(exits)), rng.choice((0, 1, 1, 2, 2, 3, 4, 4, 5, 6, 9)), rng.random() < .5, made_door(rng)
    leg = made_leg(rng, layout, *exits[gate], alighting)
    named = {'door': door, 'alighting': alighting}
    for name in ('door', 'alighting'):  # what is not said is an unknown aircraft, and boarding
        if not named[name] and rng.random() < .3:
            del named[name]
    if rng.random() < .3:
        named['parked_heading'] = rng.choice((0., rng.uniform(-180., 360.)))
        if rng.random() < .6:
            centre, height = exits[gate][0], rng.choice(((), (), (20.,)))  # a flight by hand gives its altitude too
            named['stand_position'] = (*geographic(layout, (centre[0] + rng.gauss(0, .4), centre[1] + rng.gauss(0, .4))), *height)
    fault = rng.randrange(40)
    at = int(gate[1:]) - 1
    if fault == 0:  # the deck ends before the walk does
        layout['platform']['corners_m'] = [[x * .3, y * .3] for x, y in layout['platform']['corners_m']]
    elif fault == 1:
        gate = 'G99'
    elif fault == 2:
        layout['gates'] = [row for row in layout['gates'] if row['id'] != gate]
    elif fault == 3:
        leg = drop(rng, leg, 'ground_motion', 'ground_motion.times_s', 'duration_s', 'path', 'path.0', 'path.0.3', 'path.0.1')
        leg['path'] = leg.get('path', [])[:rng.randrange(1, 3)]
    elif fault == 4:
        layout = drop(rng, layout, 'frame', 'frame.heading_deg', 'frame.latitude', 'frame.longitude', 'gates', 'platform', 'chargers', 'platform.corners_m',
                      'boarding_points', 'gates.0.radius_m', 'gates.0.id', 'gates.0.center_m', 'chargers.0.center_m', 'chargers.0.radius_m')
    elif fault == 5:
        layout = drop(rng, layout, *(f'boarding_points.{at}.{name}' for name in ('gate', 'id', 'center_m', 'size_m', 'lounge')))
    elif fault == 6:
        layout = drop(rng, layout, *(f'boarding_points.{at}.lounge.{name}' for name in (
            'corners_m', 'door_m', 'outside_m', 'aisle_m', 'stair_m', 'stair_m.top', 'stair_m.bottom', 'stair_m.drop_m', 'queue_m', 'queue_bearing_deg',
            'lift_m.inside', 'lift_m.door', 'lift_way_m', 'crew_m.way', 'crew_m.spots', 'crew_m.bearing_deg')))
    elif fault == 7 and door and door.get('cabin_path'):
        named['door'] = drop(rng, door, *(f'cabin_path.{name}' for name in (
            'floor_height_m', 'boarding.version', 'boarding.run_m', 'boarding.treads', 'boarding.step_s', 'boarding.aisle_mps', 'boarding.seat_s',
            'boarding.seat_top_m', 'boarding.seats', 'boarding.seats.0.figure', 'boarding.seats.0.forward_m', 'boarding.seats.0.right_m',
            'boarding.seats.0.facing_deg')))
    elif fault == 8:  # somebody else's room stands in the doorway
        layout['chargers'].append({'id': 'C99', 'gate': 'G99', 'radius_m': 1.5, 'center_m': layout['gates'][at]['center_m']})
    elif fault == 9 and layout['boarding_points'][at].get('lounge'):
        lounge = layout['boarding_points'][at]['lounge']
        name = rng.choice(('corners_m', 'aisle_m', 'lift_way_m', 'way'))
        (lounge.get('crew_m') or {} if name == 'way' else lounge)[name] = []
    elif fault in (10, 22):  # as far to one side as to the other, and nothing turned: the first of two equals decides
        layout['frame']['heading_deg'], point = rng.choice((0., 0)), layout['boarding_points'][at]
        layout['gates'][at]['center_m'], point['size_m'] = [0., 0.], [2.6, 2.6]
        point['center_m'] = rng.choice(([15., 15.], [-15., 15.], [15., -15.], [0., 15.], [15., 0.], [0., -15.], [0., 0.], [5., 0.], [0., -5.], [-5., 1.]))
        if rng.random() < .6:
            point.pop('lounge', None)
        named['parked_heading'] = rng.choice((0., 90., 180.))
        named.pop('stand_position', None)
        if rng.random() < .5:  # so near that the stair hand is there before the hatch is open
            named['parked_heading'], point['center_m'] = rng.choice(((0., [5., 1.]), (90., [1., -5.]), (180., [-5., -1.])))
            point.pop('lounge', None)
    elif fault in (11, 12, 13, 14):
        put_in_the_way(rng, layout, at, exits[gate][0])
    elif fault in (15, 16, 17):
        end_the_deck(rng, layout, at, *exits[gate])
    elif fault in (19, 20, 21):
        stand_by_the_stair(rng, layout, at, *exits[gate], count, named)
    elif fault == 18:  # a taxi path that begins with a stop: it says nothing of where the aircraft faces
        leg['path'][-2 if alighting else 1] = list(leg['path'][-1 if alighting else 0])
    return 'prepare', (not_turned(rng, layout), gate, count, leg), named


def made_boxes(rng, whole):
    """Boxes on a deck, on whole metres when equally short walks are wanted."""
    def number(low, high):
        return float(rng.randrange(int(low), int(high) + 1)) if whole else rng.uniform(low, high)
    boxes = []
    for _ in range(rng.choice((0, 1, 2, 4, 6, 9, 14, 24))):
        x, y = number(-40, 38), number(-30, 28)
        boxes.append((x, y, x + number(1, 6), y + number(1, 6)))
    return boxes, number


def made_rings(rng, number, count):
    rings = []
    for _ in range(count):
        x, y, size, corners = number(-30, 30), number(-25, 25), number(1, 4), rng.choice((3, 4, 4, 4, 7, 12))
        if corners == 4:
            rings.append(((x, y), (x + size, y), (x + size, y + size), (x, y + size)))
        else:
            rings.append(tuple((x + size * math.cos(2 * math.pi * k / corners), y + size * math.sin(2 * math.pi * k / corners)) for k in range(corners)))
    if count and rng.random() < .04:
        rings.append(rng.choice(((), ((1., 1.),), ((1., 1.), (2., 2.)))))
    return tuple(rings)


def made_walk(rng):
    whole = rng.random() < .5
    boxes, number = made_boxes(rng, whole)
    reach = rng.choice((1., 1., .6, 2.5))
    bounds = (-45. * reach, -35. * reach, 45. * reach, 35. * reach)
    start, end = (number(-40, 40), number(-30, 30)), (number(-40, 40), number(-30, 30))
    if rng.random() < .5:
        end = (start[0] + number(-9, 9), start[1] + number(-9, 9))
    if rng.random() < .03:
        end = start
    if boxes and rng.random() < .3:
        start = (boxes[0][0], boxes[0][1])  # along an edge is allowed
    if rng.random() < .06:  # on the very edge of the deck
        start = rng.choice(((bounds[0], start[1]), (bounds[2], start[1]), (start[0], bounds[1]), (start[0], bounds[3])))
    if rng.random() < .15 and abs(end[0] - start[0]) > 2.5:  # a wall between the two: a long way round, or none
        middle, half = (start[0] + end[0]) / 2, number(6, 40)
        boxes.append((middle - 1., start[1] - half, middle + 1., start[1] + half))
    rings = made_rings(rng, number, rng.choice((0, 1, 2, 3, 8, 11)))
    return start, end, boxes, bounds, rings


def quarter_turned(turns, *shapes):
    """Points and rings turned by quarters of a circle, to the last bit."""
    for _ in range(turns):
        shapes = [[(-y, x) for x, y in shape] for shape in shapes]
    return [tuple(tuple(point) for point in shape) for shape in shapes]


def made_tight_walk(rng):
    """Walks where little decides: as far round one side as round the other (the order of the corners tells which), between a
    box and an aircraft that touch, and from one part of a deck to another that no way leads to."""
    kind, turns, bounds = rng.randrange(4), rng.randrange(4), (-45., -35., 45., 35.)
    far = [(30. + index, 30., 30.5 + index, 31.) for index in range(rng.choice((0, 0, 7)))]
    x, y, half, deep, before, after = (float(rng.randrange(low, high)) for low, high in ((-9, 10), (-9, 10), (1, 7), (1, 7), (1, 7), (1, 7)))
    thing = [(x, y - half), (x + deep, y - half), (x + deep, y + half), (x, y + half)]
    ends = [(x - before, y), (x + deep + after, y)]
    ring = ()
    if kind == 2:
        thing, ring, ends = [(0., -9.), (5., -9.), (5., 19.), (0., 19.)], ((5., 3.), (8., 3.), (8., 6.), (5., 6.)), [(6., 0.), (6., 9.)]
    thing, ring, ends = quarter_turned(turns, thing, ring, ends)
    xs, ys = zip(*thing)
    box = (min(xs), min(ys), max(xs), max(ys))
    if kind == 1:
        return (*ends, far, bounds, (thing,))
    if kind == 3:  # a wall from one side of the deck to the other
        wall = (box[0], -36., box[2], 36.) if turns % 2 == 0 else (-46., box[1], 46., box[3])
        return (*ends, [wall, (-20., -20., -18., -18.), (20., 20., 22., 22.), *far], bounds, ())
    return (*ends, [box, *far], bounds, (ring,) if ring else ())


def made_walk_call(rng):
    name, walk = rng.choice(('route', 'route', 'crew_walk', 'crew_walk', 'whole_deck', 'short_deck', 'iterator', 'crew_way')), (made_tight_walk if rng.random() < .15 else made_walk)(rng)
    if name == 'crew_way':  # out of a door first, where an aircraft may stand
        start, *rest = walk
        way = [(start[0] + rng.uniform(-6, 6), start[1] + rng.uniform(-6, 6)) for _ in range(rng.randrange(1, 4))]
        walk = ({'spot': way[0], 'way': [*way[1:], start]}, *rest)
        if rng.random() < .3:  # it stands between two steps, neither of them inside it
            x, y = ((way[-1][k] + start[k]) / 2 for k in (0, 1))
            walk = (*walk[:4], (((x - .4, y - .4), (x + .4, y - .4), (x + .4, y + .4), (x - .4, y + .4)),))
    if name in ('route', 'crew_walk', 'crew_way') and not walk[4]:  # no aircraft is said in three ways
        walk = rng.choice((walk, walk[:4], (*walk[:4], None)))
    return name, walk, {}


def made_hairline(rng):
    """Lines and points that only just miss a box or a ring, or only just do not. One side of it is laid so that the
    limits (1e-6, 1e-9, 1e-10, 1e-12) come out to the last bit."""
    other_way, below, kind = rng.random() < .5, rng.random() < .5, rng.randrange(6)

    def placed(*points):
        points = [(x, -y if below else y) for x, y in points]
        return [(y, x) if other_way else (x, y) for x, y in points]
    slope = beside(rng, 1e-10 if kind == 1 else 1e-12)
    side = -1e-6 + slope / 2 if kind in (1, 3) else 0.
    height = beside(rng, 1e-9 if kind == 4 else 1e-6)
    line = ((-5., 0.), (5., slope)) if kind in (1, 3) else ((-5., height), (5., height))
    if kind == 5:  # it begins just inside, or just not, and leaves at once
        line, kind = ((0., rng.choice((3e-6, 2e-3, 5e-7, 1e-6))), (rng.uniform(-3., 3.), -5.)), rng.choice((0, 2))
    a, b = placed(*line[::rng.choice((1, -1))])
    corners = placed((-4., side), (4., side), (4., 3.), (-4., 3.))
    if below != other_way:
        corners.reverse()
    if kind < 2:
        xs, ys = zip(*corners)
        return 'crosses', (a, b, (min(xs), min(ys), max(xs), max(ys))), {}
    if kind < 4:
        return 'crosses_ring', (a, b, tuple(corners)), {}
    square = placed((0., 0.), (1., 0.), (1., 1.), (0., 1.))
    return 'blocked', (*placed((.5, height)), [], (tuple(square[::-1] if below != other_way else square),)), {}


def made_small(rng):
    whole = rng.random() < .5
    boxes, number = made_boxes(rng, whole)
    a, b = (number(-9, 9), number(-9, 9)), (number(-9, 9), number(-9, 9))
    box = (min(a[0], b[0]) + number(-3, 3), min(a[1], b[1]) + number(-3, 3), max(a[0], b[0]) + number(-3, 3), max(a[1], b[1]) + number(-3, 3))
    ring = made_rings(rng, lambda low, high: number(low / 6, high / 6) if low < 0 else number(low, high), 1)[0]
    kind = rng.randrange(9)
    if kind == 0:
        return 'crosses', (a, rng.choice((b, (a[0], b[1]), (b[0], a[1]), a, (a[0] + 5e-11, b[1]))), box), {}
    if kind == 1:
        return 'crosses_ring', (a, rng.choice((b, (a[0], b[1]), (b[0], a[1]), a)), ring), {}
    if kind == 2:
        return 'blocked', (a, boxes, (ring, *made_rings(rng, number, 2))), {}
    if kind == 3:
        if rng.random() < .5:  # right on a side
            side, middle = rng.randrange(4), [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]
            middle[side % 2] = box[side]
            a = tuple(middle)
        return 'blocked', (a, [box, *boxes]), {}
    if kind == 4:
        angle = rng.uniform(0., 2 * math.pi)
        away = rng.choice(((math.sin(angle), math.cos(angle)), (0., 1.), (-1., 0.)))
        around = [(a[0] - 1., a[1] - 1., a[0] + number(1, 5), a[1] + number(1, 5)), *boxes]
        if rng.random() < .5:  # on an aircraft: out of its outline, and a body's width further
            reach, around = number(1, 3), boxes
            ring = ((a[0] - reach, a[1] - reach), (a[0] + reach, a[1] - reach), (a[0] + reach, a[1] + reach), (a[0] - reach, a[1] + reach))
        if rng.random() < .25:  # clear only at the very end of the reach, one step before it, or not at all
            limit, axis = rng.choice((4., 1.)), 0 if abs(away[0]) > abs(away[1]) else 1
            box = [a[0] - 9., a[1] - 9., a[0] + 9., a[1] + 9.]
            box[axis + (2 if away[axis] > 0 else 0)] = a[axis] + away[axis] * (limit - rng.choice((.02, .07, -.02)))
            return 'clear_of', (a, away, [tuple(box)], ()), {} if limit == 4. else {'limit': limit}
        return 'clear_of', (a, away, around, rng.choice(((), (ring,)))), rng.choice(({}, {}, {'clearance': 0.}, {'limit': 1.}))
    if kind == 5:
        return 'rotate', (a, rng.choice((0., 90., rng.uniform(-360, 360)))), {}
    if kind == 6:
        points = [(number(-9, 9), number(-9, 9)) for _ in range(rng.randrange(1, 7))]
        if rng.random() < .3:  # a step shorter than the marks are written
            x, y = rng.choice(points)
            points.insert(points.index((x, y)), (x + rng.choice((0., 1e-4)), y))
        marks = [0.]
        for p, q in zip(points, points[1:]):
            marks.append(round(marks[-1] + math.dist(p, q), 3))
        return '_point_along', (points, marks, rng.choice((0., marks[-1], marks[-1] + 1.5, rng.choice(marks), rng.uniform(-1, marks[-1] + 2)))), {}
    if kind == 7:
        releases = [2. + 2. * k + rng.uniform(0, .5) for k in range(rng.randrange(0, 7))]
        schedule = {'release_s': releases, 'walk_s': rng.uniform(5, 60), 'enter_s': 1.2}
        if rng.random() < .5:
            schedule['passenger_routes'] = [{'walk_s': rng.uniform(5, 60)} for _ in releases][:rng.choice((99, 99, 99, 1))]
        moments = releases + [t + walk['walk_s'] + 1.2 for t, walk in zip(releases, schedule.get('passenger_routes', [schedule] * 9))]
        moments += [moment - .6 for moment in moments[len(releases):]]  # on their way in
        if rng.random() < .1:
            schedule = rng.choice(({}, None, {'release_s': []}, {'walk_s': 1.}, {'release_s': [1.]}, {'release_s': [1.], 'walk_s': 2.}))
        return 'onboard', (schedule, rng.choice((rng.uniform(-5, 90), *moments))), rng.choice(({}, {'alighting': True}, {'alighting': False}))
    angle, side = rng.uniform(0., 2 * math.pi), rng.choice((1., 1., -1.))
    forward = (math.sin(angle), math.cos(angle))
    return ('aircraft_rings', (made_door(rng), a, forward, (forward[1] * side, -forward[0] * side)),
            rng.choice(({}, {'crew_clearance': True}, {'crew_clearance': True}, {'margin': 0.}, {'margin': 0., 'crew_clearance': True}, {'margin': 1.2})))


def made_deck_call(rng):
    layout, exits = made_deck(rng)
    whole, gate = layout, rng.choice(list(exits))
    centre, leave = exits[gate]
    kind, at = rng.randrange(6), int(gate[1:]) - 1
    position = geographic(layout, (centre[0] + rng.gauss(0, .4), centre[1] + rng.gauss(0, .4)))
    spots = [[rng.uniform(-50, 50), rng.uniform(-50, 50)] for _ in range(4)]
    places = [geographic(layout, spot) for spot in spots]
    fault = rng.randrange(25)
    if fault == 0:
        gate = 'G99'
    elif fault == 1:
        layout = drop(rng, layout, 'boarding_points', 'chargers', 'frame.heading_deg', 'frame', 'platform', f'boarding_points.{at}.lounge',
                      f'boarding_points.{at}.lounge.corners_m', f'boarding_points.{at}.lounge.crew_m.way', f'boarding_points.{at}.lounge.crew_m.spots',
                      f'boarding_points.{at}.lounge.crew_m.bearing_deg', f'boarding_points.{at}.lounge.outside_m')
    elif (fault == 2 or kind == 0 and fault < 12) and layout['boarding_points'][at].get('lounge', {}):
        crew = layout['boarding_points'][at]['lounge'].get('crew_m')
        if crew:  # two steps on the same spot, one step, none: no direction to leave by; two that are nearly one
            crew['way'] = rng.choice(([crew['way'][1]] * 2, crew['way'][:1], []))
            crew['spots'] = crew['spots'][:rng.choice((1, 2, 3, 3))]  # fewer places than people
            if rng.random() < .7:  # in a room round the middle, perhaps as large as the deck
                crew['way'] = rng.choice(([[0., 0.], [beside(rng, .001), 0.]], [[0., 0.], [.3, .1]], [[0., 2.9], [.3, 3.]], [[2.9, 0.], [3., .3]]))
                layout['boarding_points'][at]['lounge']['corners_m'] = [[-3., -3.], [3., -3.], [3., 3.], [-3., 3.]]
                if rng.random() < .3:
                    layout['platform'] = {'corners_m': [[-3.5, -3.5], [3.5, -3.5], [3.5, 3.5], [-3.5, 3.5]]}
    layout = not_turned(rng, copy.deepcopy(layout))
    if kind == 0:
        return 'crew_station', (layout, gate, rng.choice((*ROLES, *ROLES, 'pilot'))), {}
    if kind == 1:
        return 'deck_obstacles', (layout, 'local'), {}
    if kind == 2:
        return 'gathering', (layout, gate, rng.choice((0, 1, 2, 3, 4, 7, 9))), {}
    if kind == 3:
        return 'deck_axes', (layout, spots, places), {}
    if kind == 4:
        named = rng.choice(({}, {}, {'margin': 0.}))
        return 'parked_rings', (layout, made_door(rng), *position, rng.choice((None, 0., 33., rng.uniform(-180., 360.)))), named
    target = (centre[0] + leave[0] * rng.uniform(-9, 9), centre[1] + leave[1] * rng.uniform(-9, 9))
    if rng.random() < .2:  # an aircraft that stands across the way out of the room
        position = geographic(whole, turned(whole['boarding_points'][at]['center_m'], -whole['frame']['heading_deg']))
    return 'crew_way', (layout, gate, rng.choice(ROLES), target, made_door(rng), *position, rng.uniform(0., 360.)), {}


def made_wrong(rng):
    """Values of the wrong kind are refused by both, each in its own words."""
    name, arguments, named = made_prepare(rng)
    layout, gate, count, leg = copy.deepcopy(arguments)
    wrong = rng.choice((None, 'text', {}, [None, None], ['1', '2']))
    at = next((i for i, row in enumerate(layout.get('gates', ())) if row.get('id') == gate), None)
    if at is None or count == 0 or 'path' not in leg or len(leg['path']) < 2:
        return None
    place = rng.randrange(4)
    if place == 0:
        layout['gates'][at]['center_m'] = wrong
    elif place == 1 and 'boarding_points' in layout:
        layout['boarding_points'][at]['center_m'] = wrong
    elif place == 2:
        layout['platform'] = {'corners_m': [[0., 0.], wrong]}
    else:
        leg['path'][-1 if named.get('alighting') else 0] = wrong
    return 'refused', (layout, gate, count, leg), named


def cases(rng, count):
    real = captured()
    yield from real
    yield from captured('passenger_boarding_crew')
    if real:  # the asset records of today, besides the made ones
        for asset in ('kp2a', 'kp2a_skid', 'projectairsim_airtaxi', 'volocity', 'joby_s4', 'amvlab_evtol', 'x_57', 'nasa_lift_cruise', 'nothing',
                      '', None, '../kp2a', 'kp2a/'):
            yield 'cabin_profile', (asset,), {}
            yield 'door_spec', (asset,), {}
            for alighting in (False, True):
                for _ in range(6):
                    _, arguments, named = made_prepare(rng)
                    yield 'prepare', arguments, {**named, 'door': asset, 'alighting': alighting}
    while True:
        pick = rng.random()
        if pick < .42:
            yield made_prepare(rng)
        elif pick < .60:
            yield made_deck_call(rng)
        elif pick < .78:
            yield made_walk_call(rng)
        elif pick < .93:
            yield made_small(rng)
        elif pick < .98:
            yield made_hairline(rng)
        else:
            case = made_wrong(rng)
            if case:
                yield case


# --------------------------------------------------------------------------------------------------- one calculation
def run(case):
    from models import passenger_boarding as boarding
    for memo in ('_WALKS', '_GRAPHS'):  # the reference keeps walks between calls: each answer here is worked out afresh
        getattr(boarding, memo, {}).clear()
    if hasattr(boarding, '_crew_walk'):
        boarding._crew_walk.cache_clear()
    name, arguments, named = case
    if name == 'prepare':
        if isinstance(named.get('door'), str):
            named = {**named, 'door': boarding.door_spec(named['door'])}
        return boarding.prepare(*arguments, **named), arguments[3]  # a departure's leg has waited for its passengers
    if name == 'refused':
        try:
            boarding.prepare(*arguments, **named)
        except (TypeError, ValueError, KeyError, IndexError, AttributeError):
            return 'refused'
        return 'taken'
    if name == 'deck_axes':
        layout, spots, positions = arguments
        local, position, back = boarding.deck_axes(layout)
        return [(local(spot), position(spot), back(place)) for spot, place in zip(spots, positions)]
    if name == 'deck_obstacles':
        return boarding.deck_obstacles(arguments[0], boarding.deck_axes(arguments[0])[0])
    if name == 'parked_rings' and not isinstance(arguments[1], str):
        return with_door(boarding, arguments[1], lambda: boarding.parked_rings(arguments[0], 'made', *arguments[2:], **named))
    if name == 'crew_way' and len(arguments) == 8:  # the ground crew's display: station, obstacles, aircraft and the walk
        layout, gate, role, target, door, longitude, latitude, heading = arguments
        station = boarding.crew_station(layout, gate, role)
        obstacles, bounds = boarding.deck_obstacles(layout, boarding.deck_axes(layout)[0])
        rings = with_door(boarding, door, lambda: boarding.parked_rings(layout, 'made', longitude, latitude, heading))
        return station and boarding.crew_way(station, target, obstacles, bounds, rings)
    if name == 'whole_deck':  # the search over every corner of the deck, which the search in a window has to agree with
        if not hasattr(boarding, 'deck_graph'):
            return boarding._whole_deck_walk(*arguments)
        try:
            return boarding._visibility_route(*arguments, boarding.deck_graph(*arguments[2:4]))
        except ValueError:  # there is no way
            return None
    if name == 'short_deck':
        return boarding._short_deck_walk(*arguments)
    if name == 'iterator':
        return boarding.crew_walk(*arguments[:4], iter(arguments[4]))
    return getattr(boarding, name)(*arguments, **named)


def with_door(boarding, door, calculate):
    kept, boarding.door_spec = boarding.door_spec, lambda asset: door
    try:
        return calculate()
    finally:
        boarding.door_spec = kept
