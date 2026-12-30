"""Draped streets at Jamsil. Metres east and north of the VP002 site.

The stadium is being rebuilt. The extract marks Tancheondong-ro under
construction and has a single service centreline for the entrance. These
are visual estimates of the paved corridors still visible in the scene,
including short links to the modelled drop-off. No access or routing data.
"""
from dataclasses import dataclass
import math

ORIGIN = (127.07181, 37.512246)
SCALE = (88409., 110991.)
# The old service bend ran through the hoarding. Its two sides are kept
# separate. All other service paths keep their original OSM geometry.
REALIGNED = 394535937
# The gate crosses this carriageway of Olympic-ro. The old service
# alignments have narrower lamp offsets than the new kerbs.
OLYMPIC = 218899419
RELIT = frozenset((REALIGNED, 394535938, 394535939, 788889708))
# Node on 394535939. Keep the mapped crossing, at the new approach width.
SOUTH_WALK = 10956624197
# The riverside service lane already has its own traffic and edge paint.
# Keep its pavement. Carry the footway on the bank side of the cars.
PARKING_SIDE = (1508343223, 386001074, 1508343224)
# Footprint of the small photo building between the plaza and the circle,
# absent from the lot data. Exclude it from the automatic rows of bays.
GATE_HOUSE = ((75.5, 114.), (81., 130.), (97.5, 130.), (105.5, 108.),
              (103., 101.), (98., 100.), (88., 104.))


@dataclass(frozen=True)
class Street:
    path: tuple
    width: float
    lanes: int = 0
    # Leave paint clear of junctions at either end of the line.
    clear: tuple = (0., 0.)
    walks: tuple = (1, -1)
    one_way: bool = False

    @property
    def road(self):
        from build_street_lights import Road
        return Road(1 if self.lanes >= 4 else 0, False, self.lanes or 1, self.one_way, False)

    def lines(self, frame, *, marking=False):
        from build_street_lights import road_segments
        points = [local(frame, p) for p in self.path]
        rows = list(road_segments(points, self.road))
        if not marking:
            yield from rows
            return
        if not self.lanes:
            return
        start, end = self.clear
        finish = rows[-1][4] + math.dist(rows[-1][:2], rows[-1][2:4]) - end
        for x, y, u, v, at, flags in rows:
            length = math.hypot(u - x, v - y)
            a, b = max(0., start - at), min(length, finish - at)
            if b - a < .5:
                continue
            dx, dy = (u - x) / length, (v - y) / length
            yield x + a*dx, y + a*dy, x + b*dx, y + b*dy, at + a, flags


def lonlat(point):
    return tuple(a + x / s for a, x, s in zip(ORIGIN, point, SCALE))


def local(frame, point):
    """The same road grid as the rest of the capital region."""
    return frame.local(*lonlat(point))


def flare(start, end, narrow, wide):
    """Two overlapping strips gradually open an extra lane on each side.
    The grid stores one width per segment. Keep paint on the centreline.
    """
    d = (wide - narrow) / (2 * math.dist(start, end))
    dx, dy = (start[1] - end[1]) * d, (end[0] - start[0]) * d
    return tuple(Street((start, (end[0] + side*dx, end[1] + side*dy)), narrow,
                        walks=(side,)) for side in (-1, 1))


# One surface for the two nearly touching alignments (669367835 and
# 1153202087). At the south end 1508343220 already carries one direction.
# End the two-lane section under the next bridge. North of the junction
# follow the visible pair of ramps (46713062, 46713082) up to 1508343221.
# No ground fill across the stream or the works yard.
BANK = (
    Street(((-198.16, 641.52), (-196.3, 591.), (-195., 553.), (-193.5, 523.),
            (-191.1, 505.), (-189.45, 490.73)), 7., 2, (5, 5), ()),
    Street(((-189.45, 490.73), (-176.2, 389.3)), 13.5, 4, (2, 10)),
    Street(((-176.2, 389.3), (-160.5, 276.)), 13.5, 4, (10, 2.5)),
    Street(((-160.5, 276.), (-141., 135.)), 13.5, 4, (2.5, 4.5)),
    Street(((-141., 135.), (-138.4, 116.)), 13.5, 4, (4.5, 2.75)),
    Street(((-138.4, 116.), (-125.1, 19.7)), 13.5, 4, (2.75, 4)),
    Street(((-125.1, 19.7), (-111.5, -84.8), (-106., -130.)), 13.5, 4, (4, 10), (1,)),
    Street(((-102.6, -130.), (-99.85, -154.88)), 6.75, 2, (8, 2), (1,), True),
    Street(((-99.85, -154.88), (-102.86, -175.79)), 6.75, 2, (2, 7), (1,), True),
    Street(((-101.91, -193.36), (-99.62, -247.53), (-99.13, -267.55), (-97.24, -284.66),
            (-91.41, -323.6), (-58.44, -560.36), (-53.06, -618.21), (-40.58, -668.08),
            (-28.8, -708.26), (-9.01, -752.02), (14.48, -795.63), (45.86, -840.3),
            (70.24, -871.07), (136.86, -936.85), (199.28, -997.18)), 7., 2, (6, 3), ()),
    # The junctions at the ends of Bongeunsa-ro, outside the actual span.
    Street(((-176.2, 389.3), (-193.2, 388.4)), 15.5, walks=()),
    Street(((-443.6, 358.1), (-462.3, 354.3)), 14., walks=()),
)

# The north entrance stays on the terminal side of the works fence.
# The inside service road meets the river road at the footbridge.
NORTH = (
    Street(((-141., 135.), (-112., 135.), (-80.13, 141.3), (9.62, 153.91),
            (43.16, 153.53), (94.27, 151.14)), 6.75, 2, (8, 15.5), (-1,)),
    Street(((-112., 135.), (-110.94, 48.11), (-111.72, 27.), (-113.5, 22.5),
            (-117., 20.3), (-125.1, 19.7)), 5.5, walks=(1,)),
    Street(((41.3, 168.), (29.2, 260.1), (6.93, 257.37)), 4., walks=()),
    # Follow the roundabout (788889708), keeping the central island open.
    Street(tuple((111.5 + 17.55*math.cos(i*math.pi/16), 147.7 + 17.55*math.sin(i*math.pi/16))
                 for i in range(33)), 7., walks=(1, -1), one_way=True),
)

# Keep the parked rows east of the gate clear. Split the two short
# driveways where the passenger lane in vertiport_forecourt.js meets grade.
APPROACH_WIDTH = 18.75
GATE = (161.31, -118.03)
ENTRANCE = (
    Street(((114.44, 130.36), (114.6, 119.37), (115.7, 113.8)), 8., 2, (6, 2)),
    Street(((115.7, 113.8), (122.25, 80.5), (124.21, 70.52)), 8., 2, (2, 4.5)),
    Street(((124.21, 70.52), (128.6, 48.2)), 13.5, 4, (10.5, 5.5)),
    Street(((128.6, 48.2), (140.79, -13.78), (154.8, -85.)), APPROACH_WIDTH, 6, (6, 5)),
    Street(((154.8, -85.), (157.86, -100.51)), APPROACH_WIDTH, 6, (5, 2.5)),
    Street(((157.86, -100.51), GATE), APPROACH_WIDTH, 6, (2.5, 7)),
    Street(((94., -5.), (96., 3.), (96., 15.), (97., 22.), (99.5, 28.),
            (104., 35.), (113., 41.), (128.6, 48.2)), 6., walks=(-1,), one_way=True),
    Street(((70.5, -67.), (67., -75.), (66.3, -80.), (67., -84.), (70., -88.),
            (75., -91.), (90., -91.5), (130., -89.), (154.8, -85.)), 6., walks=(1,), one_way=True),
)

STREETS = BANK + NORTH + ENTRANCE + (
    *flare((119.3, 95.5), (124.21, 70.52), 8., 13.5),
    *flare((126.06, 61.1), (128.6, 48.2), 13.5, APPROACH_WIDTH),
    *flare((-192.73, 515.8), (-189.45, 490.73), 7., 13.5),
)
# Centre, direction along the road, carriageway width, band width, one way.
# These bands depict the photograph only. They have neither signals nor stops.
CROSSINGS = (
    # The two bands on the raised T are painted on the bridge itself.
    ((-160.5, 276.), (.137, -1.), 13.5, 4., False),
    ((-138.4, 116.), (.137, -1.), 13.5, 4.5, False),
    # The west half of footway 714798859 at node 10725464403 is
    # already painted. Continue its axis across the adjoining arm.
    ((-99.4, -154.19), (-.079, -1.), 6.75, 3., True),
    ((125.75, 62.7), (.197, -1.), 13.5, 4., False),
    ((115.7, 113.8), (.197, -1.), 8., 3., False),
    ((81., 151.75), (1., -.047), 6.75, 3., False),
)

# The path on the low bank connects the two zebra crossings and the
# riverside parking aisle. Short spurs lead to the drop-off pavement.
# These are illustrative pedestrian facilities, separate from the roads.
WALKS = (
    ((-137., -53.), (-132., -51.), (-132., -43.), (-139., 9.),
     (-150., 84.), (-154.4, 113.8), (-163., 178.), (-176.6, 273.8)),
    ((-145.7, 115.), (-154.4, 113.8), (-168., 111.9), (-188.9, 105.)),
    ((-167.9, 275.), (-176.6, 273.8), (-198., 270.9), (-216.5, 268.6)),
    ((117.7, 61.1), (108., 59.2), (98., 55.), (91., 49.)),
    ((147.65, -102.5), (113., -109.), (93., -104.), (80., -95.)),
)
VERGES = (
    ((-123., -64.), (-146., 100.), (-172., 277.), (-193., 268.),
     (-175., 153.), (-159., 79.), (-138., -15.), (-127., -63.)),
    ((109., 32.), (120.4, 34.6), (142.8, -79.), (132., -81.3), (121., -38.)),
    # The ground between the service loop and the terminal still shows
    # the old stadium drive. Leave the north gate and the works open.
    ((-106., 26.), (-105., 128.), (-89., 130.), (-89., 73.), (-96., 50.), (-102., 26.)),
)
# Outer apron between the two passenger drives. Leave room for the
# turning curves and stop at the curb under the modelled forecourt.
APRON = ((72., -81.), (73., -76.), (83., -59.), (93., -41.), (99., -21.),
         (101., 15.), (104., 26.), (110., 32.), (119., 35.), (143., -79.),
         (125., -83.), (92., -86.5), (77., -86.))


POLE_SETBACK = .75
ARM = 2.2
BEDS = ((108., 14.), (111., -23.), (104., -62.))
# The route to the gate has its own paired lamps. On the other, narrower
# drives put the existing low lights on the verge and inside the circle.
SERVICE_LAMPS = (
    (-88., 135.), (-43., 141.), (4., 148.), (65., 147.5),
    (36., 175.), (31., 213.), (26., 253.),
    (102., 152.), (120., 153.), (112., 137.),
)


def plaza_lamp(x, y, side):
    return x - 1.5*side, y + 7.5*side


def lamps():
    """Centre, direction and distance from the centre to the kerb face."""
    def along(streets, stations):
        for road in streets:
            for (x, y), (u, v) in zip(road.path, road.path[1:]):
                for n in stations:
                    if v < n <= y:
                        slope = (u-x)/(v-y)
                        yield (x+slope*(n-y), n), (slope, 1.), road.width/2
    yield from along(BANK[3:7], (-109, -74, -39, -4, 32, 67, 102, 146, 181, 216, 251))
    yield from along(ENTRANCE[3:6], (-111, -73, -35, 3, 37))
    # On the flare and on the two-lane section beside the ticket office.
    yield (121.55, 84.), (-.197, 1.), 5.25
    yield (116.84, 108.), (-.197, 1.), 4.


def lamp_pools():
    """Ground below the lamp heads and their light ranks. Places supplies the posts."""
    for (x, y), (dx, dy), half in lamps():
        scale = (half + POLE_SETBACK - ARM) / math.hypot(dx, dy)
        for side in (-1, 1):
            yield (x - dy*scale*side, y + dx*scale*side), 2
    for x, y in BEDS:
        for side in (-1, 1):
            yield plaza_lamp(x, y, side), 1
