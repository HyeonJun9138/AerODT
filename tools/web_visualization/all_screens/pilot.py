"""Hands that fly the aircraft of a cockpit: from what its instruments say to lever, stick and pedals.

No part of the program: a user who has learnt to fly it. These hands know the sample of the cockpit ({position, velocity_ned_mps,
heading_deg, ...}) and a goal and nothing else, so they fly the aircraft library without a browser too.
"""
import math

METRES = 111320
HOVER = .1  # of the lever: neither up nor down


def between(value, low, high):
    return max(low, min(high, value))


def turn(angle):
    return (angle + 180) % 360 - 180


def metres(here, place):
    """How far north and east a place [longitude, latitude] lies."""
    return (place[1] - here['latitude']) * METRES, (place[0] - here['longitude']) * METRES * math.cos(math.radians(here['latitude']))


def away(sample, place):
    return math.hypot(*metres(sample['position'], place))


def bearing(sample, place):
    north, east = metres(sample['position'], place)
    return math.degrees(math.atan2(east, north)) % 360


class Hands:
    def __init__(self):
        self.lever = HOVER

    def still(self):
        self.lever = HOVER
        return {'throttle': 0, 'roll': 0, 'pitch': 0, 'yaw': 0}

    @staticmethod
    def stick(sample, place, fastest, gain):
        """Forward and to the side, in the aircraft's own frame, towards a place and slower near it."""
        north, east = metres(sample['position'], place)
        far = math.hypot(north, east)
        wanted = min(fastest, gain * far)
        heading = math.radians(sample['heading_deg'])
        way = (north / far * wanted, east / far * wanted) if far > .01 else (0, 0)
        off_north, off_east = way[0] - sample['velocity_ned_mps'][0], way[1] - sample['velocity_ned_mps'][1]
        return (off_north * math.cos(heading) + off_east * math.sin(heading), off_east * math.cos(heading) - off_north * math.sin(heading),
                way[0] * math.cos(heading) + way[1] * math.sin(heading), way[1] * math.cos(heading) - way[0] * math.sin(heading))

    def roll_to(self, sample, place):
        """On the deck: the stick is a speed of up to 3 m/s."""
        _, _, forward, side = self.stick(sample, place, 2.5, .5)
        return {'throttle': 0, 'roll': between(side / 3, -1, 1), 'pitch': between(-forward / 3, -1, 1), 'yaw': 0}

    def climb(self, sample, mps, step_s):
        """The lever for a climb (or below 0 a sink) of so many metres a second."""
        off = between(mps, -4, 7) + sample['velocity_ned_mps'][2]
        lever = self.lever + .006 * off
        if .04 < lever < .3:
            self.lever = between(self.lever + .0025 * off * min(step_s, .5), .05, .28)
        return between(lever, .04, .3)

    def fly_to(self, sample, place, height_m, step_s, fastest=12., heading=None, sink=3.):
        """As a multirotor to a place and a height above the sea, there to stand."""
        ahead, aside, _, _ = self.stick(sample, place, fastest, .12)
        up = height_m - sample['position']['altitude_m']
        yaw = between(.04 * turn(heading - sample['heading_deg']), -.6, .6) if heading is not None else 0
        return {'throttle': self.climb(sample, between(.35 * up, -sink, 6), step_s),
                'roll': between(.12 * aside, -.6, .6), 'pitch': between(-.12 * ahead, -.6, .6), 'yaw': yaw}
