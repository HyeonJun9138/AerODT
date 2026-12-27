"""Fly the preserved acute-corner geometry through each selected native model."""
import json
import math
from pathlib import Path

import pytest

from communication.python.native_model_artifacts import artifact_path
from communication.python.native_pilot import NativePilotLibrary, tuning_array
from data.python.aerodt.data.run_logger import RunLogger

ROOT=Path(__file__).resolve().parents[2]


@pytest.mark.parametrize('variant,mirror', [
    ('conventional1600', 1), ('front_tiltrotor_operational', 1), ('front_tiltrotor_operational', -1),
])
def test_ordered_short_corner_route_lands_without_capture_timeout(variant, mirror):
    route=json.loads((Path(__file__).parent/'fixtures/short_corner_route.json').read_text(encoding='utf-8'))
    for waypoint in route['waypoints']:
        waypoint[1] *= mirror
    route['heading_deg'] *= mirror
    route['landing_yaw_deg'] *= mirror
    # WP4 turns 123 degrees, then WP5 bends the other way. Turning past
    # the outbound course here requires an extra correction before WP5.
    corner, outgoing = route['waypoints'][4:6]
    exit_heading = math.atan2(outgoing[1] - corner[1], outgoing[0] - corner[0])
    exit_length = math.dist(corner[:2], outgoing[:2])
    north, east = math.cos(exit_heading), math.sin(exit_heading)
    exit_track_errors = []
    course_overshoot = yaw_overshoot = 0.
    library=NativePilotLibrary(artifact_path('pilot',variant))
    pilot=library.create(route['waypoints'],route['heading_deg'],route['landing_yaw_deg'],tuning_array(route['policy']))
    logger=RunLogger(ROOT/'data/workspace','short_corner_native_regression',dict(route,variant=variant,mirror=mirror))
    reached=set();previous=0;maximum_tilt=0
    try:
        for _ in range(1200):
            state=pilot.advance(1)
            observation=pilot.actuator_observation()
            logger.log('observation','Native acute corner mission',data={'state':state,'actuators':observation})
            index=int(state[14]);reached.add(index)
            if index in (4, 5):
                track = math.atan2(state[5], state[4])
                course_error = math.degrees(math.remainder(track - exit_heading, math.tau))
                course_overshoot = max(course_overshoot, mirror * course_error)
                yaw_overshoot = max(yaw_overshoot, mirror * math.remainder(state[7] - math.degrees(exit_heading), 360.))
                dn, de = state[1] - corner[0], state[2] - corner[1]
                # The gentle bend at its end takes all of the leg that the sharp corner before it leaves over.
                if index == 5 and .2 * exit_length < dn*north + de*east < .6 * exit_length:
                    exit_track_errors.append((abs(course_error), abs(de*north - dn*east)))
            assert previous<=index<=previous+1, 'Must preserve ordered waypoint acquisition'
            assert all(math.isfinite(v) for v in state)
            assert max(abs(state[8]),abs(state[9]))<45
            maximum_tilt=max(maximum_tilt,state[10]);previous=index
            if variant=='front_tiltrotor_operational':
                assert all(observation['rotors'][r]['tilt_actual_rad']==0 for r in ('Prop_RL_actuator','Prop_RR_actuator'))
            if state[16]:break
        assert state[16] and state[13] and int(state[14])==len(route['waypoints']), 'Mission must finish with physical touchdown'
        assert reached==set(range(len(route['waypoints'])+1))
        assert abs(state[3]-route['waypoints'][-1][2])<.01
        assert math.hypot(*state[4:6])<.25
        logger.log('result','Ordered acute turn and physical touchdown',data={
            'elapsed_s':state[0],'maximum_tilt_deg':maximum_tilt,
            'exit_course_overshoot_deg':course_overshoot,'exit_yaw_overshoot_deg':yaw_overshoot})
        if variant=='front_tiltrotor_operational':
            assert maximum_tilt>89
            assert course_overshoot < 6., f'Ground track turned {course_overshoot:.1f}° past the exit leg'
            assert yaw_overshoot < 8., f'Nose turned {yaw_overshoot:.1f}° past the exit leg'
            assert exit_track_errors
            assert all(angle < 8. and cross_track < 15. for angle, cross_track in exit_track_errors)
        logger.finish('passed')
    except BaseException as exc:
        logger.finish('failed',str(exc));raise
    finally:
        pilot.close();print('REGRESSION_RUN='+str(logger.run_dir))


@pytest.mark.parametrize('return_east_m,right_m', [(0., 0.), (-100., 0.), (0., 35.)])
def test_kp2a_near_reversal_slows_at_vertex_and_aligns(return_east_m, right_m):
    waypoints = [[0, 0, -50, 2, 0, 2], [1500, 0, -200, 47, 1, 150],
                 [3500, 0, -200, 50, 1, 150], [2200, return_east_m, -200, 50, 1, 150],
                 [200, return_east_m, -200, 50, 1, 150], [-500, return_east_m, -30, 10, 0, 10],
                 [-500, return_east_m, 0, 2, 0, 2]]
    pilot = NativePilotLibrary(artifact_path('pilot', 'front_tiltrotor_operational')).create(waypoints, 0., 180.)
    log = RunLogger(ROOT/'data/workspace', 'kp2a_course_reversal', {'waypoints': waypoints, 'right_m': right_m})
    pivot = []
    visited = []
    try:
        for _ in range(1500):
            state = pilot.advance(.5)
            idx = int(state[14])
            if not visited or idx != visited[-1]:
                visited.append(idx)
                if right_m:
                    pilot.traffic(right_m if idx == 2 else 0.)
            log.log('observation', 'Native course reversal', data={'state': state, 'actuators': pilot.actuator_observation()})
            if idx in (2, 3) and 45 < abs(state[7]) < 135:
                pivot.append((math.dist(state[1:3], [3500., right_m]), math.hypot(*state[4:6])))
            if state[16]:
                break
        assert state[13] and state[16], 'Aircraft never completed the out-and-back route'
        assert visited == list(range(len(waypoints) + 1))
        assert pivot, 'The aircraft must physically turn its nose at the reversal'
        assert max(distance for distance, speed in pivot) < 6.
        assert max(speed for distance, speed in pivot) < 1.
        log.finish('passed')
    except BaseException as exc:
        log.finish('failed', str(exc))
        raise
    finally:
        pilot.close()
        print('REVERSAL_RUN=' + str(log.run_dir))
