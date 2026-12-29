"""Tactical intent must change actual native motion and return to the route."""
import math
import pytest
from communication.python.native_model_artifacts import artifact_path
from communication.python.native_pilot import NativePilotLibrary


def test_native_right_offset_and_return_preserve_altitude_and_landing():
    library=NativePilotLibrary()
    assert library.traffic_capable, 'Build ABI 4 before validating tactical guidance'
    points=[(0,0,-30,2,0,8),(1000,0,-150,35,1,150),
            (10000,0,-150,35,1,150),(11000,0,-30,10,0,150),(11000,0,0,2,0,8)]
    pilot=library.create(points,0,0)
    diverted=[];rejoined=[];armed=False;released=False
    try:
        for _ in range(1500):
            s=pilot.advance(1)
            if s[14]==2 and s[1]>2000 and not armed:
                pilot.traffic(35,1);armed=True
            if armed and not released and 3000<s[1]<5000:
                diverted.append(s)
            if armed and s[1]>5000 and not released:
                pilot.traffic(0,1);released=True
            if released and 6500<s[1]<8000:
                rejoined.append(s)
            if s[16]:break
        assert diverted and max(r[2] for r in diverted)>20
        assert rejoined and max(abs(r[2]) for r in rejoined)<8
        assert max(abs(r[3]+150) for r in diverted+rejoined)<3
        assert s[16] and s[13] and math.dist(s[1:4],(11000,0,0))<.5
    finally:pilot.close()


def test_invalid_traffic_intent_is_rejected_without_touching_physics():
    pilot=NativePilotLibrary().create([(0,0,-30,2,0,8),(0,0,0,2,0,8)],0,0)
    try:
        for right,speed in [(float('nan'),1),(-1,1),(100,1),(10,.2)]:
            with pytest.raises(ValueError):pilot.traffic(right,speed)
    finally:pilot.close()


def flown_round_two_bends(side, right_m, speed):
    """Where a KP-2A flies on its wing round a gentle bend and, 940 m on, a wider one to the same side: (north, east) per second.
    It is told this from the first bend on."""
    legs, courses = (4000, 940, 7000), (0, 10, 43)
    ways, place = [(0, 0, -30, 2, 0, 8), (1500, 0, -300, 47, 1, 150)], (1500, 0)
    for length, course in zip(legs, courses):
        turned = math.radians(side * course)
        place = place[0] + length * math.cos(turned), place[1] + length * math.sin(turned)
        ways.append((*place, -300, 66.9, 1, 150))
    ways += [(place[0] + 1000, place[1], -30, 10, 0, 150), (place[0] + 1000, place[1], 0, 2, 0, 8)]
    pilot = NativePilotLibrary(artifact_path('pilot', 'kp2a_tiltrotor')).create(ways, 0, 0)
    places = []
    try:
        for _ in range(400):
            s = pilot.advance(1)
            if s[1] > ways[2][0] and not places:
                pilot.traffic(right_m, speed)
            if s[1] > ways[2][0]:
                places.append((s[1], s[2]))
            if math.dist(s[1:3], ways[3][:2]) > 3000 and places:
                break
    finally:
        pilot.close()
    return places


def right_of(line, place):
    """How far to the right of a flown line this place is."""
    at = min(range(1, len(line) - 1), key=lambda i: math.dist(line[i], place))
    (a, b), (c, d) = line[at - 1], line[at + 1]
    return ((c - a) * (place[1] - b) - (d - b) * (place[0] - a)) / math.dist(line[at - 1], line[at + 1])


@pytest.mark.parametrize('side', [1, -1])
def test_bends_take_nothing_of_the_room_between_two_that_pass(side):
    """One that slows down stays on the line of a fast one, and one that comes past keeps to the right of it all the way round."""
    fast = flown_round_two_bends(side, 0, 1)
    slow, passing = flown_round_two_bends(side, 0, .75), flown_round_two_bends(side, 55, .75)
    assert max(abs(right_of(fast, place)) for place in slow[:-5]) < 8
    moved = [right_of(fast, place) for place in passing[:-5]]
    assert max(moved) < 65 and min(moved[24:]) > 25, 'it moves over by two metres a second'
