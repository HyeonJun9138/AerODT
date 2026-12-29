"""mission/manual_gate.py and vehicle_twin/manual_gate.py: the gates of drawn decks, and whole flights by hand from a gate and back.

Most flights are of a simple aircraft that is written here, some of the KP-2 on its plant: with every instrument (GateFlight) and as
an aircraft of the practice field. Every state for the screen and every event of the log counts, through a hash and a few to read."""
import hashlib
import math
from functools import lru_cache
from pathlib import Path

from models.vertiport_layout import generate_layout

COMPARE_INPUTS = False
PORTS = Path('data/simulation/examples/seoul_uam/vertiports.json').resolve()
REQUESTS = ('call_carrier', 'board', 'taxi_out', 'taxi_in', 'dock', 'alight', 'charge', 'disconnect', 'next', 'nothing', '', None, 3)


# ---- the decks -----------------------------------------------------------------------------------------------------------

@lru_cache(maxsize=1)
def definitions():
    from solutions.aam.flight_simulation.mission.vertiport_sites import practice_ports
    return list(practice_ports([PORTS]).values())


@lru_cache(maxsize=32)
def drawn(number, north_m, east_m):
    """A deck of the network, moved near the place the site begins at."""
    from solutions.aam.flight_simulation.mission.vertiport_sites import metres_per_degree
    first, record = definitions()[0], definitions()[number]
    north, east = metres_per_degree(first['latitude'])
    moved = dict(record, latitude=first['latitude'] + north_m/north, longitude=first['longitude'] + east_m/east)
    return dict(moved, layout=generate_layout(moved))


def changed(layout, changes):
    """Layouts with less on them, or with other roles of their pads."""
    layout = dict(layout)
    for what, value in changes:
        if what == 'chargers':
            layout['chargers'] = [c for i, c in enumerate(layout['chargers']) if i % value]
        elif what == 'boarding_points':
            layout['boarding_points'] = [c for i, c in enumerate(layout['boarding_points']) if i % value]
        elif what == 'roles':
            layout['fatos'] = [dict(f, role=value[i % len(value)]) for i, f in enumerate(layout['fatos'])]
        elif what == 'edges':
            layout['edges'] = [e for i, e in enumerate(layout['edges']) if i % value]
        elif what == 'one_way':  # nobody comes back from a pad
            layout['edges'] = [dict(e, **{'from': e['to'], 'to': e['from'], 'direction': 'forward'}) if e['kind'] == 'approach' else e for e in layout['edges']]
        elif what == 'cut_bay':  # one of the robots, or two, cannot leave its place
            from engine.simulation.skid_transport import carrier_bays
            cut = {junction for _, junction, _ in [*carrier_bays('VP', layout, (0., 0.)).values()][value]}
            layout['edges'] = [e for e in layout['edges'] if not {e['from'], e['to']} & cut]
    return layout


def site_of(decks):
    from solutions.aam.flight_simulation.mission.vertiport_sites import fato_position, metres_per_degree
    records = [drawn(*deck[:3]) for deck in decks]
    records = [dict(r, id=f'VP{i}', layout=changed(r['layout'], deck[3])) for i, (r, deck) in enumerate(zip(records, decks))]
    latitude, longitude, _ = fato_position(records[0], 'takeoff')
    north, east = metres_per_degree(latitude)
    ports = [dict(id=r['id'], role='origin' if i == 0 else 'destination', north_m=(r['latitude'] - latitude)*north, east_m=(r['longitude'] - longitude)*east,
                  record=r) for i, r in enumerate(records)]
    ports.append(dict(id='far', role='other', north_m=9000., east_m=0.))
    return dict(id='made_up', range_m=3000, ceiling_m=200, pad_radius_m=6., origin=dict(latitude=latitude, longitude=longitude, orthometric_height_m=30.), vertiports=ports)


# ---- the cases -----------------------------------------------------------------------------------------------------------

def changes(rng):
    return tuple(rng.sample([('chargers', rng.randint(1, 4)), ('boarding_points', rng.randint(2, 4)), ('edges', rng.choice([2, 7, 13, 40])),
                             ('roles', rng.choice([('takeoff', 'landing'), ('landing', 'takeoff'), ('landing',), ('both',), ('takeoff',)]))], rng.choice([0, 0, 1, 2])))


def asked(rng):
    return dict(kind='stand', deck=(rng.randrange(19), 0., 0., changes(rng)), gate=rng.choice([None, 'first', 'last', 'middle', 'G99']), seats=rng.randint(1, 4),
                asset=rng.choice(['kp2a', 'kp2a_skid', 'joby_s4']), points=[(rng.uniform(-80, 80), rng.uniform(-80, 80)) for _ in range(6)],
                pose=rng.choice([None, (rng.uniform(-2, 2), rng.uniform(-2, 2), rng.uniform(0, 360))]))


def service_of(rng):
    service = dict(passengers=rng.choice([0, 0, 1, 2, 4]), exterior=rng.choice([None, 'wheels', 'skid', 'skid', 'skid']))
    odd = rng.random()
    if odd < .06:
        service['passengers'] = rng.choice([True, 5, -1, 2.0, 'two', None])
    elif odd < .16:
        service.update(rng.choice([dict(vertiport='VP0', gate='first'), dict(vertiport='VP1', gate='last'), dict(vertiport='VP1', gate='first')]))
    elif odd < .22:
        service.update(rng.choice([dict(vertiport='VP0'), dict(gate='G01'), dict(vertiport='VP9', gate='G01'), dict(vertiport=3, gate='G01'), dict(vertiport=3, gate=4),
                                   dict(vertiport='VP0', gate='G77')]))
    return service


def handful(rng):
    """Buttons that may or may not be allowed now, and hands on the sticks."""
    kind = rng.random()
    if kind < .5:
        return ('ground', rng.choice(REQUESTS))
    if kind < .6:
        return ('action', rng.choice(['takeoff', 'land', 'return', 'pause', 'pause', 'cancel_assist']), None)
    if kind < .7:
        return ('action', 'wind', dict(speed_mps=rng.uniform(0, 8), from_deg=rng.uniform(0, 360), **({'profile': rng.choice(['steady', 'gust', 'veer'])} if rng.random() < .7 else {})))
    if kind < .85:
        return ('set_input', {axis: rng.uniform(-1, 1) for axis in rng.sample(['forward', 'right', 'climb', 'yaw'], 2)})
    return ('step', rng.choice([1, 5, 30]))


def orders_of(rng, calm=False):
    """From the gate to a pad, up, over to a pad of this deck or the next, in, and served."""
    odd = lambda share: [handful(rng) for _ in range(rng.choice([1, 2, 3]))] + [('free',)] if not calm and rng.random() < share else []
    plan = [*odd(.25), ('leave',), *odd(.15), ('drive', rng.choice([0, 0, 1, 2]), calm or rng.random() < .7), *odd(.15), ('take_off',), *odd(.1), ('step', rng.choice([20, 150]))]
    plan += [('fly_to', rng.choice([0, 1] if calm else [0, 0, 1, 1, 2]), rng.randrange(3))]
    plan += [('land',), *odd(.15), ('arrive', not calm and rng.random() < .3), *odd(.15), ('drive', rng.choice([0, 0, 2]), True), ('serve', 400 if calm else 40), *odd(.15), ('leave',), ('step', 20)]
    return plan


def flight(rng, craft, calm=False):
    near = rng.choice([(140., 60.), (-90., 160.)])
    service = service_of(rng) if not calm else dict(passengers=2, exterior=rng.choice(['wheels', 'skid']))
    if craft == 'kp2c_v21':  # carries nobody
        service['passengers'] = 0
    decks = [(rng.randrange(19), 0., 0., changes(rng) if rng.random() < .2 else ()), (rng.randrange(19), *near, ())]
    return dict(kind='flight', craft=craft, decks=decks, service=service,
                heading=rng.uniform(0, 360), battery=rng.choice([None, 100., 62., 9.]) if craft == 'simple' else None,
                live_wind=rng.random() < .8, wind=rng.choice([None, (3., -2., 0.)]), orders=orders_of(rng, calm), mode=rng.choice(['normal', 'sport', 'cinema']))


def cases(rng, count):
    yield from (asked(rng) for _ in range(12))
    yield from (flight(rng, 'simple') for _ in range(4))
    for exterior in ('wheels', 'skid'):
        back = [('leave',), ('drive', 0, True), ('stage', 'departure'), ('ground', 'taxi_in'), ('ground', 'call_carrier'), ('note',)]
        for change in (('one_way', None), ('cut_bay', slice(0, 1)), ('cut_bay', slice(1, 3)), ('cut_bay', slice(0, 3))):
            case = flight(rng, 'simple', True)
            yield dict(case, decks=[(rng.randrange(19), 0., 0., (change,))], service=dict(passengers=1, exterior=exterior), orders=back)
        for told in (('north_mps', .8), ('east_mps', -.4), ('climb_mps', -.3), ('climb_mps', .25)):  # landed, but not at rest for a while
            yield dict(flight(rng, 'simple', True), slide=(*told, 25.), service=dict(passengers=1, exterior=exterior))
    for craft in ('practice', 'kp2a_v04'):
        for exterior in ('wheels', 'skid'):
            yield dict(flight(rng, craft, True), service=dict(passengers=2, exterior=exterior))
    while True:
        kind = rng.random()
        yield asked(rng) if kind < .5 else flight(rng, 'simple') if kind < .94 else flight(rng, rng.choice(['practice', 'kp2a_v04', 'kp2c_v21']))


# ---- how it is flown -----------------------------------------------------------------------------------------------------

class Craft:
    """Follows its command with a lag, stands on the ground at height 0. Some have a battery of their own, some a wind that changes."""
    native = None

    def __init__(self, heading, battery, live_wind, wind, slide=None):
        self.slide, self.flown, self.touched = slide, False, None
        self.place, self.speed, self.heading, self.time, self.battery, self.live_wind = [0., 0., 0.], [0., 0., 0.], heading, 0., battery, live_wind
        self.wind_ned_mps, self.wind_profile = wind or (0., 0., 0.), 'steady'

    @property
    def local_wind_ned_mps(self):
        return tuple(v*(1 + .1*math.sin(self.time)) for v in self.wind_ned_mps)

    def change_wind(self, base, profile):
        self.wind_ned_mps, self.wind_profile = tuple(base), profile

    def set_wind(self, base):
        self.change_wind(base, 'steady')

    def close(self):
        self.live_wind = False

    def observe(self):
        n, e, h = self.place
        grounded = h <= 0. and self.speed[2] <= 0.
        state = dict(time_s=self.time, north_m=n, east_m=e, altitude_m=h, heading_deg=self.heading, north_mps=self.speed[0], east_mps=self.speed[1],
                     climb_mps=self.speed[2], grounded=grounded, pitch_deg=0., roll_deg=0., rotors_rpm=[0. if grounded else 500.]*2, flight_regime='hover', sensors={})
        if self.slide and self.touched is not None and 2. < self.time - self.touched < self.slide[2]:
            state[self.slide[0]] = self.slide[1]
        return state if self.battery is None else dict(state, battery_pct=self.battery)

    def step(self, north, east, climb, yaw_rate, seconds):
        share = min(1., 2*seconds)
        for axis, wanted in enumerate((north, east, climb)):
            self.speed[axis] += share*(wanted - self.speed[axis])
            self.place[axis] += self.speed[axis]*seconds
        if self.place[2] > 1.:
            self.flown, self.touched = True, None
        elif self.place[2] <= 0. and self.flown and self.touched is None:
            self.touched = self.time
        if self.place[2] <= 0.:
            self.place[2], self.speed = 0., [self.speed[0]*.5, self.speed[1]*.5, max(0., self.speed[2])]
        self.heading = (self.heading + yaw_rate*seconds) % 360
        self.time += seconds
        if self.battery is not None:
            self.battery -= .01*seconds
        return self.observe()


class Log:
    def __init__(self):
        self.events = []

    def log(self, event, message, *, data=None, **more):
        self.events.append((event, repr(valued(data))))

    def finish(self, status, error=None):
        self.events.append(('finish', status, error))


# Of the day the comparison is made; the flights without a gate compare it. The others are told since 2026-12-30 only: the
# crew of the stand, whether the cable is in, and the surfaces (compared in the vdt_flight case).
DATED = ('magnetometer', 'crew', 'plugged', 'surface_deg', 'control_surface_deg')


def valued(value):
    if isinstance(value, dict):
        return {name: valued(item) for name, item in value.items() if name not in DATED}
    if isinstance(value, (list, tuple)):
        return type(value)(map(valued, value))
    return float(value) if type(value) is int else value


def gate_named(site, service):
    """'first' and 'last' for a real gate of the port."""
    from solutions.aam.flight_simulation.mission.manual_gate import gate_choices
    port = next((p for p in site['vertiports'] if p['id'] == service.get('vertiport')), None)
    if service.get('gate') in ('first', 'last') and port:
        service = dict(service, gate=gate_choices(port)[0 if service['gate'] == 'first' else -1][0])
    return service


def open_flight(case, log):
    from solutions.aam.flight_simulation.mission import manual_gate
    # Since 2026-12-30 it takes time to plug the cable in, as on a day. The reference charges at once.
    if not hasattr(manual_gate, 'at_once'):
        profile_of = manual_gate.energy_profile
        manual_gate.energy_profile = manual_gate.at_once = lambda *seats: dict(profile_of(*seats), connect_delay_s=0.)
    site, craft = site_of(case['decks']), case['craft']
    service = gate_named(site, case['service'])
    profile = dict(id='kp2a', mass_kg=2192.76, speed_mps=12., climb_mps=3., descent_mps=2., yaw_rate_deg_s=40., rotor_span_m=10., collision_radius_m=5., takeoff_height_m=3.,
                   endurance_minutes=30, aam_practice=True, wind_profiles=['steady', 'gust', 'veer'])
    if craft == 'simple':
        aircraft = Craft(case['heading'], case['battery'], case['live_wind'], case['wind'], case.get('slide'))
        return manual_gate.PracticeGateFlight(aircraft, site, profile, dict(id='free'), mode=case['mode'], logger=log, service=service), site
    if craft == 'practice':
        from solutions.aam.flight_simulation.mission.aam_practice import AamPractice
        aircraft = AamPractice('kp2a', heading_deg=case['heading'], root=Path.cwd(), wind_ned_mps=case['wind'] or (0., 0., 0.))
        return manual_gate.PracticeGateFlight(aircraft, site, dict(profile, speed_mps=5., yaw_rate_deg_s=12.), dict(id='free'), mode=case['mode'], logger=log, service=service), site
    from cases.vdt_flight import model_of
    from communication.python.vdt_control import VdtSimpleFlight
    from engine.runtime.vdt_kp2 import Kp2Runtime
    from solutions.aam.aircraft_analysis.vehicle_twin.manual_gate import GateFlight
    origin = site['origin']
    runtime = Kp2Runtime(craft, VdtSimpleFlight, heading_deg=case['heading'], home=(origin['latitude'], origin['longitude'], 30.), wind_ned_mps=case['wind'] or (0., 0., 0.))
    return GateFlight(runtime, site, model_of(craft), dict(id='free', waypoints=[]), mode=case['mode'], logger=log, setup_receipt={'a': 1}, service=service), site


def turned(degrees):
    return (degrees + 180) % 360 - 180


class Pilot:
    """Sees what the screen shows, and nothing else."""

    def __init__(self, flight, site, fast, charges=True):
        self.charges = charges
        self.flight, self.site, self.seen, self.story, self.fast = flight, site, hashlib.sha256(), [], fast
        self.last = flight.snapshot()

    def step(self, dt=None):
        dt = dt or (.2 if self.fast else .04)
        self.last = self.flight.step(dt)
        told = self.last if self.charges else dict(self.last, ground_service=dict(self.last['ground_service'], charger=None))
        self.seen.update(repr(valued(told)).encode())
        return self.last

    def note(self):
        s = self.last
        left_out = DATED if self.charges else (*DATED, 'charger')
        s = dict(s, ground_service={name: value for name, value in s['ground_service'].items() if name not in left_out})
        self.story.append([s[key] for key in ('time_s', 'north_m', 'east_m', 'altitude_m', 'heading_deg', 'phase', 'battery_pct', 'ground_service')])

    def until(self, ends, seconds):
        for _ in range(round(seconds/(.2 if self.fast else .04))):
            if ends(self.last):
                return True
            self.step()
        return ends(self.last)

    def ground(self, request):
        # An aircraft that only estimates its battery is charged since 2026-12-30 (test_practice_gate.py). Not in the reference.
        if request == 'charge' and not self.charges:
            return
        self.flight.action('ground', request)
        self.last = self.flight.snapshot()

    def stage(self, *names, seconds=150):
        return self.until(lambda s: s['ground_service']['stage'] in names, seconds)

    def carrier(self, phase):
        return self.until(lambda s: s['ground_service'].get('carrier', {}).get('phase') == phase, 150)

    def leave(self):
        service = self.last['ground_service']
        if service['stage'] == 'service':
            self.ground('next')
        if self.flight.skid:
            self.until(lambda s: s['ground_service']['carrier']['phase'] != 'clear', 250)
            self.ground('call_carrier')
            if service['passengers']:
                self.carrier('secured')
                self.ground('board')
            self.carrier('loaded')
        elif service['passengers']:
            self.ground('board')
            self.stage('boarded')
        self.note()
        self.ground('taxi_out')

    def drive(self, hands, dock):
        """hands: 1 turns at the end, 2 docks and takes off before the stick is let go."""
        for _ in range(1300 if self.fast else 6500):
            guide = self.last['ground_service'].get('drive')
            if not guide:
                return
            if guide['can_dock']:
                break
            error = turned(guide['bearing_deg'] - self.last['heading_deg'])
            back = abs(error) > 90
            error = turned(error + 180) if back else error
            forward = min(.7, max(0., (guide['next_m'] - 1.)*.23)) if abs(error) < 10 else 0.
            if guide['remaining_m'] <= 1.9:
                forward = error = 0.
            self.flight.set_input({'forward': -forward if back else forward, 'right': error*.35})
            self.step()
        if hands:
            self.flight.set_input({'right': 1.})
            for _ in range(9):
                self.step()
            if hands == 2:
                self.refused('dock')
                self.refused('takeoff', self.flight.action)
        self.note()
        self.flight.set_input({})
        self.step()
        self.until(lambda s: s['ground_service'].get('drive', {}).get('can_dock', True), 20)
        if dock:  # an aircraft on its wheels may start from here
            self.ground('dock')

    def refused(self, request, ask=None):
        try:
            (ask or self.ground)(request)
        except ValueError as error:
            self.story.append(str(error))

    def take_off(self):
        self.stage('departure', 'away', seconds=60)
        self.flight.action('takeoff')
        self.until(lambda s: s['phase'] == 'flying', 60)

    def fly_to(self, deck, pad):
        """Over a pad, or beside the decks; the nose is turned there first."""
        ports = [p for p in self.site['vertiports'] if p.get('record')]
        port = ports[deck % len(ports)]
        fato = port['record']['layout']['fatos'][pad % len(port['record']['layout']['fatos'])]
        north, east = port['north_m'] + fato['center_m'][1] + (300. if deck > 1 else 0.), port['east_m'] + fato['center_m'][0]
        for _ in range(1500 if self.fast else 4000):
            dn, de = north - self.last['north_m'], east - self.last['east_m']
            if math.hypot(dn, de) < .6 or self.last['phase'] != 'flying':
                break
            heading = math.radians(self.last['heading_deg'])
            pace = min(1., math.hypot(dn, de)/25)/max(1e-9, math.hypot(dn, de))
            self.flight.set_input({'forward': pace*(dn*math.cos(heading) + de*math.sin(heading)), 'right': pace*(de*math.cos(heading) - dn*math.sin(heading)), 'yaw': .2})
            self.step()
        self.flight.set_input({})
        self.note()

    def serve(self, seconds):
        self.stage('unload', 'service', seconds=60)
        if self.last['ground_service']['stage'] == 'unload':
            self.ground('alight')
            self.stage('service')
        self.ground('charge')
        self.until(lambda s: s['ground_service']['stage'] == 'charged', seconds)
        self.note()
        self.ground('disconnect')

    def arrive(self, hurry):
        self.stage('arrival', 'away', seconds=30)
        self.note()
        if self.flight.skid:
            if hurry:
                self.refused('call_carrier')
            self.until(lambda s: s['ground_service']['carrier']['phase'] != 'clear', 250)
            self.ground('call_carrier')
            self.carrier('loaded')
        self.ground('taxi_in')

    def follow(self, name, *rest):
        if name == 'step':
            for _ in range(rest[0]):
                self.step()
        elif name == 'free':  # hands off again, and no pause
            self.flight.set_input({})
            if self.last['paused']:
                self.flight.action('pause')
            self.step()
        elif name == 'ground':
            self.ground(*rest)
        elif name == 'action':
            self.flight.action(*rest)
        elif name == 'set_input':
            self.flight.set_input(*rest)
        elif name == 'land':
            self.flight.action('land')
            self.until(lambda s: s['grounded'] and s['phase'] == 'ready', 120)
        else:
            getattr(self, name)(*rest)


def frame_of(flight):
    frame = flight.frame
    return frame.stand, frame.motion, frame.to_native(3., 4.), frame.to_site(3., 4.)


def fly(case):
    log = Log()
    flight, site = open_flight(case, log)
    pilot = Pilot(flight, site, case['craft'] == 'simple', case['craft'] != 'simple' or case['battery'] is not None)
    try:
        pilot.story.append((flight.stage, flight.skid, flight.stand.gate, flight.stand.parked, {k: dict(v) for k, v in flight.bays.items()}, frame_of(flight)))
        for order in case['orders']:
            try:
                pilot.follow(*order)
            except ValueError as error:
                pilot.story.append(('refused', order[0], str(error)))
                pilot.last = flight.snapshot()
        pilot.note()
        shown = flight.instruments()
        pilot.story.append((frame_of(flight), flight.stage, flight.stand.port['id'], shown['gate_walks'], shown['gate_carriers'],
                            flight.carrier and (flight.carrier.phase, flight.carrier.elapsed, flight.carrier.inbound)))
    finally:
        flight.close()
    return pilot.seen.hexdigest(), pilot.story, log.events[-40:], len(log.events)


# What the reference walks around: the outline of the Joby S4 before it was modelled again on 2026-12-29.
OUTLINE = [[[-3.781, -0.161], [-3.28, -0.967], [-0.408, -1.033], [-0.051, -1.032], [2.365, -0.565], [2.715, -0.312],
            [2.715, 0.342], [2.415, 0.544], [-0.051, 1.062], [-0.408, 1.063], [-3.28, 0.998], [-3.781, 0.191]],
           [[0.192, 5.09], [0.642, 5.09], [0.642, 5.54], [0.192, 5.54]]]


def door_of(asset):
    """The class in C++ is handed the door, the Python one read it."""
    from models.passenger_boarding import door_spec
    from solutions.aam.flight_simulation.mission import manual_gate
    if hasattr(manual_gate, 'GateProcedure'):
        return asset
    door = door_spec(asset)
    return dict(door, ground_footprint=dict(door['ground_footprint'], pieces=OUTLINE)) if asset == 'joby_s4' else door


def look(case):
    from solutions.aam.flight_simulation.mission.manual_gate import Stand, gate_choices, gate_preview
    site = site_of([case['deck']])
    port = site['vertiports'][0]
    choices = gate_choices(port)
    names = [gate for gate, _ in choices]
    gate = {'first': names[:1], 'last': names[-1:], 'middle': names[len(names)//2:]}.get(case['gate'], [case['gate']])
    stand = Stand(port, site['origin'], (gate or [None])[0])
    where = [stand.point(xy) for xy in case['points']]
    pads = [stand.at_pad(dict(north_m=n, east_m=e)) for n, e in map(stand.local, where)]
    pads += [stand.at_pad(dict(zip(('north_m', 'east_m'), stand.local(stand.point(f['center_m']))))) for f in stand.layout['fatos']]
    pose = case['pose'] and (stand.parked[0] + case['pose'][0], stand.parked[1] + case['pose'][1], case['pose'][2])
    walks = []
    for leaving in (False, True):
        try:
            walks.append(stand.walk(case['seats'], door_of(case['asset']), leaving, pose))
        except ValueError as error:
            walks.append(str(error))
    try:
        shown = gate_preview(site, *(('VP0', gate[0]) if gate else ()))
    except ValueError as error:
        shown = str(error)
    for asked_for in ('VP9', None):  # no such deck; and the one the flight starts from
        try:
            shown = shown, gate_preview(site, asked_for)
        except ValueError as error:
            shown = shown, str(error)
    return (choices, stand.gate, stand.charger, stand.pad, stand.route['nodes'], stand.route['distance_m'], stand.parked, stand.outbound, stand.preview(), where, pads,
            [stand.local(p) for p in where], [stand.coordinates(*p) for p in case['points']], walks, shown)


def run(case):
    return look(case) if case['kind'] == 'stand' else fly(case)
