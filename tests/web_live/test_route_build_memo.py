"""What callers may write into, the way through a network and the taxi profile
of a path, is their own copy; the network itself is read as it is now."""
import pytest

from models import flight_plan, ground_motion, scheduled_route
from tests.web_live.test_scenario_engine import NETWORK


def test_a_network_is_read_as_it_is_now_and_an_answer_is_its_callers_own():
    start, end = 'fato:VP1:F1', 'fato:VP2:F2'
    first = flight_plan.air_path(NETWORK, start, end)
    assert first['nodes'] == [start, 'WP1', 'WP2', end]
    # What one caller writes into its answer is not in the next one.
    first['nodes'].append('mine')
    first['points'].clear()
    first['ground'][0]['altitude_m'] = -1.
    second = flight_plan.air_path(NETWORK, start, end)
    assert second['nodes'] == [start, 'WP1', 'WP2', end] and len(second['points']) == 4 and second['ground'][0]['altitude_m'] == 30.
    # A place that stands in for one schedule's unknown name is in no later answer.
    names = [start, '영등포', '가칭', '신림동', end]
    route = scheduled_route.resolve(NETWORK, names, start, end, ('가칭',))
    assert route['provisional_waypoints'] == ['가칭'] and route['nodes'][2] == 'provisional:가칭:WP1:WP2'
    with pytest.raises(ValueError, match='가칭'):
        scheduled_route.resolve(NETWORK, names, start, end)
    # An edit on the map is another network.
    drawing = dict(NETWORK, links=NETWORK['links'][:2])
    assert flight_plan.air_path(drawing, start, end) is None
    drawing = dict(drawing, links=[*drawing['links'], NETWORK['links'][2]])
    assert flight_plan.air_path(drawing, start, end) == second == flight_plan.air_path(NETWORK, start, end)


def test_taxi_profiles_of_one_path_are_equal_and_aligned_copies_stay_apart():
    points = [(37.5, 126.9), (37.5003, 126.9), (37.5003, 126.9004)]
    a = ground_motion.prepare(points, 4.0, 30.0)
    b = ground_motion.prepare(list(points), 4.0, 30.0)
    assert a[0] == b[0] and a[1] == b[1] and a[2] == b[2] and a[3] == b[3]
    assert a[0] is not b[0] and a[1] is not b[1]
    leg = {'ground_motion': a[1], 'duration_s': a[3]}
    ground_motion.align_start(leg, 90.0)
    assert 'heading_alignment' in a[1] and 'heading_alignment' not in b[1]
    # Writing into one profile's lists reaches neither the other nor the next.
    a[1]['times_s'][0] = -1.0
    a[1]['headings_deg'][0] = -1.0
    fresh = ground_motion.prepare(points, 4.0, 30.0)[1]
    assert b[1]['times_s'][0] == 15.0 == fresh['times_s'][0] and b[1]['headings_deg'][0] == fresh['headings_deg'][0] != -1.0
    # Another speed is another profile; a degenerate path is answered as before.
    assert ground_motion.prepare(points, 2.0, 30.0)[3] > b[3]
    assert ground_motion.prepare([(37.5, 126.9)], 4.0, 30.0) == ([(37.5, 126.9)], None, 0.0, 30.0)
