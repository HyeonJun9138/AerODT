"""Observed close followers must be able to diverge from a fixed paused return."""
from copy import deepcopy
import math

import pytest

from digital_twin.simulation.holding_queue import relative
from test_paused_queue_escape import point, stopped_leader


def close_pair():
    queue, observations = stopped_leader()
    observations[1]['position'] = point(60, 60)
    return queue, observations


@pytest.mark.parametrize('reverse', [False, True])
def test_close_follower_can_increase_gap_to_settled_paused_return(reverse):
    queue, observations = close_pair()
    if reverse:
        observations.reverse()
    start = next(o['position'] for o in observations if o['owner'] == 'B')
    before = deepcopy(queue.reservations)
    assert queue.transfer_clear('B', start, point(60, 240), observations, 120, 45, 35)
    assert queue.reservations == before, 'clearance query cannot drop approach ownership'


@pytest.mark.parametrize('change', ['moving', 'braking', 'unsettled', 'unassigned', 'hypothetical'])
def test_close_escape_never_treats_real_motion_or_unknown_intention_as_a_fixed_stop(change):
    queue, observations = close_pair()
    start = observations[1]['position']
    if change == 'moving':
        queue.reservations['A'].pop('return_hold')
        queue.reservations['A']['movement_target'] = point(0, 400)
    elif change == 'braking':
        observations[0]['velocity'] = (0., 2., 0.)
    elif change == 'unsettled':
        queue.reservations['A']['return_hold'] = point(30, 0)
    elif change == 'unassigned':
        queue.reservations.pop('B')
    else:
        observations[1]['position'] = point(60, -60)
    assert not queue.transfer_clear('B', start, point(60, 240), observations, 120, 45, 35)


@pytest.mark.parametrize('target', [point(60, -120), point(60, 100), point(60, 240, 310),
                                  point(60, 500), point(1000, 0, 42)])
def test_close_escape_cannot_cross_descend_remain_close_or_take_a_long_shortcut(target):
    queue, observations = close_pair()
    assert not queue.transfer_clear('B', observations[1]['position'], target, observations, 120, 45, 35)


def test_commanded_escape_serializes_the_paused_return_until_it_is_actually_clear():
    queue, observations = close_pair()
    start, end = observations[1]['position'], point(60, 240)
    assert queue.transfer_clear('B', start, end, observations, 120, 45, 35)
    queue.reservations['B'].update(state='moving', movement_target=end)
    assert not queue.transfer_clear('A', observations[0]['position'], point(1000, 0), observations, 120, 45, 35)
    observations[1]['position'] = end
    queue.reservations['B']['state'] = 'holding'
    assert queue.transfer_clear('A', observations[0]['position'], point(1000, 0), observations, 120, 45, 35)


def test_recorded_magok_close_pair_has_a_bounded_level_exit():
    queue, observations = close_pair()
    a = (37.59534993635516, 126.81078380000496, 333.60119117220904)
    b = (37.594762926503336, 126.81012666576324, 327.5728328944465)
    queue.reservations['A'].update(return_hold=a, movement_target=a,
        rejoin=(37.5640822, 126.7911739, 42.), target=(37.56293883653779, 126.79261631690663, 52.))
    queue.reservations['B'].update(target=(37.5643831, 126.79282059379134, 52.),
        rejoin=(37.5643831,126.7907807,42.))
    observations[0]['position'], observations[1]['position'] = a, b
    gap = relative(a,b)
    assert 87 < math.hypot(*gap[:2]) < 88
    exits = []
    for angle in range(0, 360, 15):
        rad = math.radians(angle)
        target = (b[0]+180*math.cos(rad)/111320.,
                  b[1]+180*math.sin(rad)/(111320.*math.cos(math.radians(b[0]))), b[2])
        if queue.transfer_clear('B', b, target, observations, 120, 45, 35):
            exits.append(target)
    assert exits, 'recorded stopped pair is locked despite safe lateral separation'
