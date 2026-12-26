"""One flight by hand from stand to stand: climb, cruise with the autopilot, landing on the gate, then door, passengers, cable, a walk outside."""
import math

from given_manual import Stick, decks

WEIGHT = 5
AT = '/api/simulation'
STEPS = (('charge', 1), ('disembark', 1), ('open_door', 1), ('close_door', 1), ('open_door', 6), ('close_door', 4), ('open_door', 6), ('disembark', 45), ('crew_out', 1), ('charge', 40), ('crew_out', 3),
         ('close_door', 1), ('crew_in', 2), ('crew_in', 1), ('charge', 20), ('close_door', 4), ('release', 1), ('open_door', 8), ('release', 8), ('next_flight', 1))


def within(value, limit):
    return max(-limit, min(limit, value))


class Pilot(Stick):
    """Steers by what the answers say, as a person does by the picture."""
    trim = .135

    def way(self, to):
        """Metres and direction to a place."""
        at = self.sample['position']
        north, east = (to[1] - at['latitude']) * 111320, (to[0] - at['longitude']) * 111320 * math.cos(math.radians(to[1]))
        return math.hypot(north, east), math.degrees(math.atan2(east, north))

    def lever(self, climb):
        """The lever for a climb speed, with the engines upright."""
        error = climb + self.sample['velocity_ned_mps'][2]
        self.trim = within(self.trim + .0004 * error, 1)
        return max(0., min(1., self.trim + .01 * error))

    def turned(self, heading):
        return (heading - self.sample['heading_deg'] + 180) % 360 - 180

    async def climb(self, height, heading):
        """Upright, up to a height above the stand, and into the direction of the flight."""
        base = self.sample['position']['altitude_m']
        for _ in range(1600):
            left = base + height - self.sample['position']['altitude_m']
            turn = self.turned(heading)
            if left < 5 and abs(turn) < 6:
                break
            await self.hold(.05, 5, throttle=self.lever(within(.35 * left, 8)), yaw=within(.03 * turn, .5) if left < height - 15 else 0)

    async def cruise(self):
        """Engines forward until the autopilot may take over; then until it gives the flight back."""
        level = self.sample['position']['altitude_m']
        for step in range(1200):
            if self.sample['tilt_deg'] > 86 and self.sample['speed_mps'] > 33:
                break
            await self.hold(.05, 5, throttle=.6, pitch=within(.004 * (level - self.sample['position']['altitude_m']) + .02 * self.sample['velocity_ned_mps'][2], .15), flight_mode='fixed_wing')
        self.s.note('before the autopilot', [self.sample[name] for name in ('tilt_deg', 'speed_mps', 'heading_deg')])
        await self.ask(type='autopilot', request_id='on', enabled=True)
        for step in range(1500):
            await self.hold(1, 20, throttle=.6, flight_mode='fixed_wing')
            if step % 10 == 0:
                self.s.note('under way', [self.sample['position'], self.sample['heading_deg'], self.sample['speed_mps'], self.sample['roll_deg']])
            if not (self.sample.get('autopilot') or {}).get('enabled'):
                break

    async def land(self, to, floor):
        """Upright again, over the stand, down."""
        for step in range(12000):
            away, heading = self.way(to)
            turn = math.radians(self.turned(heading))
            north, east, _ = self.sample['velocity_ned_mps']
            nose = math.radians(self.sample['heading_deg'])
            speed = min(12, .12 * away)
            forward = speed * math.cos(turn) - (north * math.cos(nose) + east * math.sin(nose))
            right = speed * math.sin(turn) - (east * math.cos(nose) - north * math.sin(nose))
            height = self.sample['position']['altitude_m'] - floor
            if not self.sample['airborne'] and height < 3:
                break
            down = -within(.25 * height, 3) if away < 1.2 or height < 4 and away < 2.5 else within(.3 * (40 - height), 4)
            await self.hold(.05, 5, throttle=self.lever(min(down, -.6) if away < 1.2 else down), pitch=within(-.12 * forward, .9), roll=within(.12 * right, .9))
        for _ in range(12):
            await self.hold(1, 20)


async def story(s):
    ports = [row['id'] for row in (await s.get(f'{AT}/plans/options', keep=False)).json['vertiports']]
    kept = (await s.post(f'{AT}/plans', {'from_vertiport': ports[7], 'to_vertiport': ports[2], 'passengers': 2, 'control_mode': 'manual'})).json
    plan = kept.get('plan', kept)
    cruise = [leg for leg in plan['legs'] if leg.get('stage') == 'cruise']
    route, end = [point for leg in cruise for point in leg['path']], plan['legs'][-1]['path'][-1]
    s.note('the route', route)
    socket = await s.socket(f'{AT}/manual', 'to the other gate')
    await socket.send({'plan_id': kept.get('plan_id') or kept.get('id'), 'altitude_m': 80, 'contact_decks': decks(kept, 80)})
    ready = await socket.receive(20)
    pilot = Pilot(s, socket, kept)
    await pilot.hold(1)
    ahead = next((point for point in route if pilot.way(point)[0] > 1200), route[-1])
    await pilot.climb(max(60, route[0][2] - 80), pilot.way(ahead)[1])
    s.note('climbed', pilot.sample['position'])
    await pilot.cruise()
    for before in (0, 4.5, 60, 1e4):
        shown = await s.get(f'{AT}/runs/{ready["run_id"]}/prediction?seconds={max(0, pilot.sample["time_s"] - before)}', label='of the flight by hand')
        s.sure(shown.status == 200, 'a prediction of the flight by hand')
    s.note('given back', [pilot.sample.get('autopilot'), pilot.way(end), pilot.sample['time_s']])
    await pilot.land(end, 80)
    s.note('landed', [pilot.way(end)[0], pilot.sample['airborne'], pilot.sample['speed_mps'], pilot.sample['time_s'], pilot.sample.get('ground_handling')])
    done = []
    for number, (action, seconds) in enumerate(STEPS):
        answer = await pilot.ask(type='ground', request_id=f'gate {number}', action=action)
        done += [action] if answer and answer.get('accepted') else []
        await pilot.hold(seconds, 20)
    s.sure({'open_door', 'disembark', 'charge', 'crew_out', 'crew_in', 'release'} <= set(done), f'the steps at the gate, not only {done}')
    await socket.send({'type': 'stop'})
    await socket.receive(3, label='stopped')
    await socket.close()
