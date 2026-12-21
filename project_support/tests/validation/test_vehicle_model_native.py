"""Actual per-aircraft runtime selection and manual/automatic flight evidence."""
import hashlib
import json
import math
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import pytest

from data.python.aerodt.data.run_logger import RunLogger
from digital_twin.model_library import vehicle_flight_models
from user_application.uam_mission.vehicle_execution import VehiclePilotLibraries, manual_for_plan
from project_support.tests.web_live.test_flight_plan import plan
from project_support.tests.web_live.test_physical_console import saved

ROOT=Path(__file__).resolve().parents[3]
JOBY_ROTORS = tuple(f'Prop_{index}_actuator' for index in range(1, 7))
AMVLAB_ROTORS = tuple(f'Prop_{index}_actuator' for index in range(1, 9))
NATIVE_FLIGHT_AIRCRAFT = ('kp2a', 'projectairsim_airtaxi', 'joby_s4', 'amvlab_evtol')


@pytest.mark.parametrize("identifier", NATIVE_FLIGHT_AIRCRAFT)
def test_native_identification_checks_the_rotor_and_hinge_connections_even_when_counts_match(identifier):
    from communication.python.manual_runtime import ManualRuntime
    from communication.python.native_model_artifacts import artifact_path
    from digital_twin.dynamics import resolve_flight

    choice = resolve_flight("aam", identifier)
    path = artifact_path("manual", choice.package.native_variant, ROOT)
    runtime = ManualRuntime(0., path)
    try:
        runtime.step(steps=1)
        state = runtime.actuator_observation()
    finally:
        runtime.close()
    choice.check_observation(state, first_tick=True)
    propellers, hinges = state["rotors"], state["tilts"]
    left, right, *_ = hinges.values()
    wrong = dict(propellers)
    wrong["unknown"] = wrong.pop(left["rotor_id"])
    with pytest.raises(ValueError, match="flight_model"):
        choice.check_observation(dict(state, rotors=wrong))
    with pytest.raises(ValueError, match="flight_model"):
        choice.check_observation(dict(state, rotors=[None]*choice.rotor_count))
    old = left["rotor_id"]
    left["rotor_id"] = right["rotor_id"]
    with pytest.raises(ValueError, match="flight_model"):
        choice.check_observation(state)
    left.update(rotor_id=old, actual_rad=left["actual_rad"]+.25)
    with pytest.raises(ValueError, match="flight_model"):
        choice.check_observation(state)


def test_interleaved_civil_aircraft_preserve_every_sample_when_speed_changes():
    """The same commanded ticks must have the same motion, hinges and sensor sequence."""
    from communication.python import drone_conventional_runtime as runway, drone_runtime as rotor
    from digital_twin.dynamics import resolve_flight

    libraries = VehiclePilotLibraries(ROOT)
    cases = ([("aam", name) for name in NATIVE_FLIGHT_AIRCRAFT]
             + [("multirotor", name) for name in rotor.load_profiles()]
             + [("conventional", name) for name in runway.load_profiles()])

    def run(case, speeds):
        family, name = case
        tick_ns = round(resolve_flight(family, name).step_s * 1e9)
        if family == "aam":
            selected = vehicle_flight_models.for_aircraft(name)
            speed = selected.tested_cruise_mps
            route = [(0, 0, -60, 2.54, 0, 4), (1800, 0, -230, min(speed, 47.), 1, 95),
                     (6200, 0, -230, speed, 1, 95), (8300, 0, -65, min(speed, 40.), 0, 45),
                     (8300, 0, 0, 1.52, 0, 3)]
            vehicle = libraries.for_model(selected.id).create(route, 0., 0.)
        elif family == "multirotor":
            vehicle = rotor.DroneRuntime(name, heading_deg=35., wind_ned_mps=(.5, -.5, 0.))
        else:
            vehicle = runway.ConventionalDroneRuntime(name, heading_deg=210.)
            rotation = runway.load_profiles()[name]["rotation_speed_mps"]
            rotated_at = None
        digest = hashlib.sha256()
        peak = 0.
        try:
            for k in range(400 if family == "aam" else 80):
                group = speeds[k % len(speeds)]
                if family == "multirotor":
                    command = ((0., 0., 2., 0.) if k < 20 else (3., -2., 0., 5.) if k < 50 else (0., 0., -1., 0.))
                elif family == "conventional":
                    if rotated_at is None and vehicle.observe()["airspeed_mps"] >= rotation:
                        rotated_at = k
                    command = ((1., 0., 0., 0.) if rotated_at is None else
                               (1., .65, 0., 0.) if k < rotated_at + 8 else (0., -.12, 0., 0.))
                for _ in range(8 // group):
                    state = vehicle.advance(.04 * group) if family == "aam" else vehicle.step(*command, .04 * group)
                if family == "aam":
                    sample = vehicle.actuator_observation()
                    check_identity(sample, selected)
                    assert sample["physics_time_s"] == pytest.approx((k + 1) * .32, abs=1e-7)
                    peak = max(peak, abs(state[10]))
                    state = (state, sample)
                else:
                    # 320 ms need not contain an integral number of 3 or 6 ms
                    # ticks. Accumulate elapsed time before counting whole ticks.
                    ticks = ((k + 1) * 320_000_000) // tick_ns
                    assert round(state["time_s"] * 1e9) == ticks * tick_ns
                    peak = max(peak, state["altitude_m"])
                digest.update(json.dumps(state, sort_keys=True, allow_nan=False).encode())
        finally:
            vehicle.close()
        assert peak > (75. if family == "aam" else 1.), case
        return digest.digest()

    # Include simultaneous handles of the same package as well as different aircraft.
    with ThreadPoolExecutor(max_workers=8) as workers:
        futures = {case: [workers.submit(run, case, steps) for steps in ((1,), (8,), (1, 8, 2, 4))]
                   for case in cases}
        for case, runs in futures.items():
            assert len({r.result() for r in runs}) == 1, case


@pytest.mark.parametrize("kind", ["manual", "pilot"])
def test_rejects_incorrectly_packaged_library_before_flying(monkeypatch, kind):
    from user_application.uam_mission import vehicle_execution
    from communication.python.native_model_artifacts import artifact_path

    # A deployment error put a six-rotor DLL under a quad's name.
    wrong = artifact_path(kind, "joby_tiltrotor", ROOT)
    # Accept the same optional weather selector as the real artifact lookup.
    def wrong_package(requested_kind, variant, root, *, weather=False):
        assert requested_kind == kind and variant == "front_tiltrotor_operational"
        return wrong

    monkeypatch.setattr(vehicle_execution, "artifact_path", wrong_package)
    with pytest.raises(ValueError, match="flight_model.*front_tilt1600"):
        if kind == "pilot":
            VehiclePilotLibraries(ROOT).for_model("front_tilt1600")
        else:
            # X-57 still flies the shared front-tilt model; KP-2A has its own (ADR 20261214_kp2a_dynamics_tiers).
            manual_for_plan(0, plan(visual_asset_id="x_57", passengers=2), ROOT).close()


@pytest.fixture(params=['kp2a','projectairsim_airtaxi'])
def aircraft(request):
    return request.param


def check_identity(observation, selected):
    for field in ('package_id','package_version','controller_id','airframe','mass_kg'):
        assert observation[field]==getattr(selected,field)
    assert len(observation['rotors'])==selected.rotor_count
    assert len(observation['tilts'])==selected.tilt_count
    for hinge in observation['tilts'].values():
        assert math.isfinite(hinge['rate_radps']) and math.isfinite(hinge['target_rad'])
    if selected.id=='front_tilt1600':
        assert all(abs(observation['rotors'][key]['tilt_actual_rad'])<1e-12
                   for key in ('Prop_RL_actuator','Prop_RR_actuator'))
    if selected.id == 'joby_tilt6':
        actual = joby_tilt_degrees(observation)
        assert all(-1e-7 <= angle <= 90.001 for angle in actual[:4])
        assert all(-90.001 <= angle <= 1e-7 for angle in actual[4:])
        tilts = {tilt['rotor_id']: tilt['actual_rad'] for tilt in observation['tilts'].values()}
        assert set(tilts) == set(JOBY_ROTORS)
        assert all(math.isclose(tilts[key], observation['rotors'][key]['tilt_actual_rad'], abs_tol=1e-7)
                   for key in JOBY_ROTORS)
    if selected.id == 'amvlab_tilt8':
        actual = tilt_degrees(observation, AMVLAB_ROTORS)
        assert all(-1e-7 <= angle <= 90.001 for angle in actual), 'all eight hinges swing forward the same way'


def tilt_degrees(observation, rotors):
    assert set(observation['rotors']) == set(rotors)
    return tuple(math.degrees(observation['rotors'][key]['tilt_actual_rad']) for key in rotors)


def joby_tilt_degrees(observation):
    assert set(observation['rotors']) == set(JOBY_ROTORS)
    return tuple(math.degrees(observation['rotors'][key]['tilt_actual_rad']) for key in JOBY_ROTORS)


def test_front_tiltrotor_keeps_pitch_authority_through_adjacent_opposite_turns():
    # Rounded Incheon -> Suseo departure. The 309 m intermediate leg changes
    # course twice as the climb ends and the requested cruise speed increases.
    waypoints = [
        (0, 0, -42, 2.54, 0, 2.55),
        (324, 372, -67, 47.33, 1, 150),
        (647, 744, -89, 47.33, 1, 150),
        (3236, 3719, -325, 47.33, 1, 150),
        (3314, 4018, -321, 66.88, 1, 150),
        (4729, 6602, -283, 66.88, 1, 150),
        (3532, 9836, -279, 66.88, 1, 150),
        (1982, 15089, -280, 66.88, 1, 150),
        (2108, 19537, -326, 66.88, 1, 150),
        (-673, 22063, -392, 66.88, 1, 150),
    ]
    pilot = VehiclePilotLibraries(ROOT).for_model("front_tilt1600").create(waypoints, 53., 53.)
    visited = set()
    try:
        for _ in range(1500):
            state = pilot.advance(.2)
            target = int(state[14])
            visited.add(target)
            if target >= 3:
                assert max(abs(state[8]), abs(state[9])) < 45, (state[0], target, state[8:10])
            if target >= 4:
                assert -state[3] > 245, (state[0], target, -state[3])
            if target >= 6:
                break
    finally:
        pilot.close()
    assert {3, 4, 5, 6} <= visited


def test_front_tiltrotor_preserves_control_surface_reserve_in_a_climbing_turn():
    # Rounded Jamsil -> Incheon departure. Enter the second turn climbing
    # from 286 to 321 m, still on the wing, with the next bend already ahead.
    vertices = [
        (0, 0, -109), (-338, -7, -126), (-677, -15, -183),
        (-1015, -22, -260), (-1323, 9, -262), (-1624, 118, -265),
        (-2046, -64, -316), (-2417, -568, -362), (-2675, -1375, -362),
        (-3564, -2508, -362), (-4151, -2954, -317), (-4458, -3514, -274),
        (-4480, -4830, -413), (-4315, -6552, -316), (-3919, -7937, -272),
        (-3926, -8522, -286), (-4040, -9098, -321), (-3701, -9819, -297),
        (-3376, -10464, -288), (-3125, -11576, -281), (-2626, -12366, -279),
    ]
    waypoints = [(*point, 2.54, 0, 6.56) if i == 0 else
                 (*point, 47.33 if i < 4 else 66.88, 1, 150)
                 for i, point in enumerate(vertices)]
    pilot = VehiclePilotLibraries(ROOT).for_model("front_tilt1600").create(waypoints, 113., 113.)
    visited = set()
    try:
        for _ in range(900):
            state = pilot.advance(.5)
            target = int(state[14])
            visited.add(target)
            if target >= 14:
                assert max(abs(state[8]), abs(state[9])) < 45, (state[0], target, state[8:10])
                assert -state[3] > 240, (state[0], target, -state[3])
            if target >= 18:
                break
    finally:
        pilot.close()
    assert {14, 15, 16, 17, 18} <= visited


def test_joby_native_pilot_takes_off_transitions_cruises_and_lands():
    selected = vehicle_flight_models.for_aircraft('joby_s4')
    assert (selected.id, selected.airframe) == ('joby_tilt6', 'vtol-joby-tiltrotor')
    speed = selected.tested_cruise_mps
    cruise_altitude_m = 230.
    waypoints = [
        (0, 0, -60, 2.54, 0, 4),
        (1800, 0, -cruise_altitude_m, min(speed, 47.), 1, 95),
        (6200, 0, -cruise_altitude_m, speed, 1, 95),
        (8300, 0, -65, min(speed, 40.), 0, 45),
        (8300, 0, 0, 1.52, 0, 3),
    ]
    interval_s = .5
    log = RunLogger(ROOT / 'data/workspace', 'joby_native_transition', {
        'flight_model': selected.reference(), 'waypoints': waypoints,
        'physics_step_s': .004, 'observation_step_s': interval_s,
    })
    pilot = None
    try:
        pilot = VehiclePilotLibraries(ROOT).for_model(selected.id).create(waypoints, 0., 0.)
        initial = pilot.advance(0.)
        assert abs(initial[3]) < .01 and math.hypot(*initial[4:6]) < .01, 'Start on the departure deck'
        milestones = {}
        acquired = {0}
        steady_cruise_s = 0.
        maximum_speed_mps = 0.
        previous_index = 0
        for _ in range(2000):
            state = pilot.advance(interval_s)
            observation = pilot.actuator_observation()
            check_identity(observation, selected)
            assert all(math.isfinite(value) for value in state)
            angles = joby_tilt_degrees(observation)
            time_s, north_m, east_m, down_m = state[:4]
            horizontal_speed = math.hypot(*state[4:6])
            waypoint_index = int(state[14])
            assert previous_index <= waypoint_index <= previous_index + 1, 'Acquire the waypoints in order'
            previous_index = waypoint_index
            acquired.add(waypoint_index)
            magnitudes = tuple(map(abs, angles))
            assert state[10] == pytest.approx(sum(magnitudes) / len(angles), abs=.001)
            upright = max(magnitudes) < 1.
            fully_tilted = min(angles[:4]) > 87. and max(angles[4:]) < -87.
            frame = {'time_s': time_s, 'north_m': north_m, 'east_m': east_m,
                     'altitude_m': -down_m, 'horizontal_speed_mps': horizontal_speed,
                     'waypoint': waypoint_index, 'grounded': bool(state[13]),
                     'tilt_deg_by_rotor': dict(zip(JOBY_ROTORS, angles)),
                     'thrust_n_by_rotor': {key: rotor['thrust_n']
                                           for key, rotor in observation['rotors'].items()}}
            log.log('observation', 'Native Joby state and measured actuators', data={
                'state': state, 'actuator_observation': observation, 'guidance': pilot.guidance_status(),
            })
            maximum_speed_mps = max(maximum_speed_mps, horizontal_speed)
            if waypoint_index == 0 and -down_m > 20. and upright and not state[13]:
                milestones.setdefault('vertical_takeoff', frame)
            if waypoint_index in (1, 2) and 20. < min(magnitudes) and max(magnitudes) < 70. and not state[13]:
                milestones.setdefault('forward_transition', frame)
            if waypoint_index == 2 and fully_tilted and abs(down_m + cruise_altitude_m) < 5. and abs(horizontal_speed - speed) < 1.:
                steady_cruise_s += interval_s
                if steady_cruise_s >= 5.:
                    milestones.setdefault('wingborne_cruise', frame)
            else:
                steady_cruise_s = 0.
            if waypoint_index >= 3 and upright and -down_m > 15. and not state[13]:
                milestones.setdefault('vertical_approach', frame)
            if state[16]:
                assert state[13] and upright, 'Finish physically grounded with all six props upright'
                assert abs(down_m) < .01 and horizontal_speed < .25
                assert math.hypot(north_m - waypoints[-1][0], east_m) < 5.
                milestones['touchdown'] = frame
                break
        report = {'flight_model': selected.reference(), 'stages': milestones,
                  'maximum_speed_mps': maximum_speed_mps, 'waypoints_acquired': sorted(acquired)}
        (log.run_dir / 'metrics.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
        assert list(milestones) == ['vertical_takeoff', 'forward_transition', 'wingborne_cruise',
                                    'vertical_approach', 'touchdown'], report
        assert acquired == set(range(len(waypoints) + 1))
        log.log('result', 'Native Joby transition acceptance', data=report)
        log.finish('passed')
    except BaseException as exc:
        log.finish('failed', str(exc))
        raise
    finally:
        if pilot is not None:
            pilot.close()
        print('JOBY_NATIVE_RUN=' + str(log.run_dir))


@pytest.mark.parametrize('aircraft', NATIVE_FLIGHT_AIRCRAFT)
def test_manual_selected_model_takeoff_hold_cruise_return_and_cutoff(aircraft):
    built = plan(visual_asset_id=aircraft, passengers=2)  # every cabin seats two since 2026-12-14 (the air taxi exactly two)
    selected=vehicle_flight_models.for_plan(built)
    built['aircraft']['cruise_speed_mps']=selected.tested_cruise_mps
    m=manual_for_plan(0,built)
    logger=RunLogger(ROOT/'data/workspace','vehicle_binding_manual',{'flight_model':selected.reference()})
    def fly(seconds,**command):
        rows=[]
        for i in range(round(seconds*10)):
            state=m.step(steps=25,**command);obs=m.actuator_observation()
            check_identity(obs,selected)
            assert all(math.isfinite(x) for x in state)
            if i%5==0:logger.log('observation','manual command and native state',data={'command':command,'state':state,'actuator_observation':obs})
            rows.append(state)
        return rows
    try:
        assert fly(3,throttle=.1)[-1][12]
        lifted=fly(45,throttle=.13)[-1]
        assert abs(lifted[6]+.8)<.04 and not lifted[12]
        held=fly(20,throttle=.1)
        assert max(abs(s[3]-lifted[3]) for s in held)<1
        assert abs(held[-1][6])<.005
        cruise=fly(120,throttle=1,wing=True)[-1]
        assert cruise[10]>85
        assert abs(math.hypot(*cruise[4:6])-selected.tested_cruise_mps)<.25
        m.guidance(True,heading=cruise[7],down=cruise[3],speed=selected.tested_cruise_mps)
        assert m.step(1,wing=True,steps=0)==cruise
        assisted=fly(25,throttle=1,wing=True)[-1]
        assert abs(assisted[3]-cruise[3])<1
        assert abs(math.hypot(*assisted[4:6])-selected.tested_cruise_mps)<.25
        m.guidance(False)
        returned=fly(110,throttle=.1)[-1]
        assert returned[10]<1 and math.hypot(*returned[4:6])<.25
        assert abs(returned[3]-assisted[3])<1
        landed=fly(65,throttle=.07)[-1]
        assert landed[12] and abs(landed[3])<.01
        fly(8,throttle=0)
        assert m.collective()==0
        assert max(r['thrust_n'] for r in m.actuator_observation()['rotors'].values())<.01
        logger.finish('passed')
    except BaseException as exc:
        logger.finish('failed',str(exc));raise
    finally:m.close();print('MANUAL_RUN='+str(logger.run_dir))


def test_amvlab_native_pilot_takes_off_transitions_cruises_and_lands():
    """The 6-seat airframe (AMVLab) flies its own eight-tilt dynamics: rotor lift, transition, wingborne cruise, return."""
    selected = vehicle_flight_models.for_aircraft('amvlab_evtol')
    assert (selected.id, selected.airframe, selected.rotor_count, selected.tilt_count) == (
        'amvlab_tilt8', 'vtol-octo-tiltrotor', 8, 8)
    speed = selected.tested_cruise_mps
    cruise_altitude_m = 230.
    waypoints = [
        (0, 0, -60, 2.54, 0, 4),
        (1800, 0, -cruise_altitude_m, min(speed, 47.), 1, 95),
        (6200, 0, -cruise_altitude_m, speed, 1, 95),
        (8300, 0, -65, min(speed, 40.), 0, 45),
        (8300, 0, 0, 1.52, 0, 3),
    ]
    log = RunLogger(ROOT / 'data/workspace', 'amvlab_native_transition', {
        'flight_model': selected.reference(), 'waypoints': waypoints, 'observation_step_s': .5})
    pilot = None
    try:
        pilot = VehiclePilotLibraries(ROOT).for_model(selected.id).create(waypoints, 0., 0.)
        pilot.advance(0.)
        milestones, acquired, steady_cruise_s, previous_index = {}, {0}, 0., 0
        for _ in range(2400):
            state = pilot.advance(.5)
            observation = pilot.actuator_observation()
            check_identity(observation, selected)
            assert all(math.isfinite(value) for value in state)
            angles = tilt_degrees(observation, AMVLAB_ROTORS)
            time_s, north_m, east_m, down_m = state[:4]
            horizontal_speed = math.hypot(*state[4:6])
            waypoint_index = int(state[14])
            assert previous_index <= waypoint_index <= previous_index + 1, 'Acquire the waypoints in order'
            previous_index = waypoint_index
            acquired.add(waypoint_index)
            upright = max(angles) < 1.
            frame = {'time_s': time_s, 'north_m': north_m, 'altitude_m': -down_m,
                     'horizontal_speed_mps': horizontal_speed, 'waypoint': waypoint_index,
                     'tilt_deg_by_rotor': dict(zip(AMVLAB_ROTORS, angles)),
                     'thrust_n_by_rotor': {key: rotor['thrust_n'] for key, rotor in observation['rotors'].items()}}
            log.log('observation', 'Native AMVLab state and measured actuators', data={
                'state': state, 'actuator_observation': observation})
            if waypoint_index == 0 and -down_m > 20. and upright and not state[13]:
                milestones.setdefault('vertical_takeoff', frame)
            if waypoint_index in (1, 2) and 20. < min(angles) and max(angles) < 70. and not state[13]:
                milestones.setdefault('forward_transition', frame)
            if (waypoint_index == 2 and min(angles) > 87. and abs(down_m + cruise_altitude_m) < 5.
                    and abs(horizontal_speed - speed) < 1.):
                steady_cruise_s += .5
                if steady_cruise_s >= 5.:
                    # Wingborne: the eight rotors push forward and the wing carries the aircraft.
                    assert max(frame['thrust_n_by_rotor'].values()) < .5 * selected.mass_kg * 9.80665 / 8
                    milestones.setdefault('wingborne_cruise', frame)
            else:
                steady_cruise_s = 0.
            if waypoint_index >= 3 and upright and -down_m > 15. and not state[13]:
                milestones.setdefault('vertical_approach', frame)
            if state[16]:
                assert state[13] and upright, 'Finish physically grounded with all eight props upright'
                assert abs(down_m) < .01 and horizontal_speed < .25
                assert math.hypot(north_m - waypoints[-1][0], east_m) < 5.
                milestones['touchdown'] = frame
                break
        report = {'flight_model': selected.reference(), 'stages': milestones, 'waypoints_acquired': sorted(acquired)}
        (log.run_dir / 'metrics.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
        assert list(milestones) == ['vertical_takeoff', 'forward_transition', 'wingborne_cruise',
                                    'vertical_approach', 'touchdown'], report
        assert acquired == set(range(len(waypoints) + 1))
        log.log('result', 'Native AMVLab transition acceptance', data=report)
        log.finish('passed')
    except BaseException as exc:
        log.finish('failed', str(exc))
        raise
    finally:
        if pilot is not None:
            pilot.close()
        print('AMVLAB_NATIVE_RUN=' + str(log.run_dir))


@pytest.mark.parametrize('aircraft', (*NATIVE_FLIGHT_AIRCRAFT, 'kp2a_skid'))
def test_single_flight_runner_uses_selected_aircraft_to_destination(aircraft):
    from digital_twin.dynamics import resolve_flight
    from digital_twin.simulation import native_flight_engine
    built = plan(visual_asset_id=aircraft, passengers=2)  # every cabin seats two since 2026-12-14 (the air taxi exactly two)
    assert built['aircraft']['asset_id'] == aircraft
    selected=vehicle_flight_models.for_plan(built)
    logger=RunLogger(ROOT/'data/workspace','vehicle_binding_single',{'flight_model':selected.reference(),'plan':built})
    try:
        flown=native_flight_engine.run(built,2,root=ROOT)
        # A single KP-2A flies its VDT airframe (ADR 20261214_kp2a_dynamics_tiers); the others their package.
        single=resolve_flight('aam',aircraft,use='single')
        vdt=single.engine=='vdt_jsbsim'
        observations=[]
        for state in flown['states']:
            logger.log('observation','single flight native state',data=state)
            if state.get('actuator_observation'):
                obs=state['actuator_observation'];observations.append(obs)
                if vdt:assert (obs['package_id'],obs['mass_kg'])==('vdt_kp2',2192.76)
                else:check_identity(obs,selected)
        assert flown['summary']['engine']==('vdt-jsbsim-aerodt' if vdt else 'native-fastphysics-simpleflight')
        assert len(observations)>100
        assert max(max(r['tilt_actual_rad'] for r in obs['rotors'].values()) for obs in observations)>math.radians(85)
        if aircraft == 'joby_s4':
            air = [state for state in flown['states'] if state.get('actuator_observation')]
            assert any(state['stage'] == 'takeoff' and not state['grounded'] for state in air)
            assert any(state['stage'] == 'cruise' and
                       max(joby_tilt_degrees(state['actuator_observation'])[4:]) < -85. for state in air)
            assert air[-1]['stage'] == 'landing' and air[-1]['grounded']
            assert air[-1]['speed_mps'] < .25
            assert max(map(abs, joby_tilt_degrees(air[-1]['actuator_observation']))) < 1.
        assert any(s['stage']=='gate_in' for s in flown['states'])
        logger.log('result','single flight summary',data=flown['summary']);logger.finish('passed')
    except BaseException as exc:
        logger.finish('failed',str(exc));raise
    finally:print('SINGLE_RUN='+str(logger.run_dir))


@pytest.mark.parametrize('aircraft', NATIVE_FLIGHT_AIRCRAFT)
def test_batch_and_incremental_entries_share_selected_model_trajectory(aircraft):
    import subprocess
    from communication.python.native_model_artifacts import artifact_path
    from digital_twin.simulation import native_flight_engine as single
    selected=vehicle_flight_models.for_aircraft(aircraft)
    points=[(0,0,-30,2,0,1.5),(200,0,-30,8,0,8),(200,0,0,2,0,1.5)]
    wire=[dict(zip(('north_m','east_m','down_m','speed_mps','fixed_wing','capture_m'),p)) for p in points]
    process=subprocess.run([str(artifact_path('flight_runner',selected.native_variant))],
        input=single.render_input(wire,timeout_s=300,emit_s=1,landing_yaw_deg=0),text=True,capture_output=True,timeout=60,check=True)
    rows,ending,error=single.parse_output(process.stdout)
    assert error is None and ending['reached']==3
    pilot=VehiclePilotLibraries(ROOT).for_model(selected.id).create(points,0,0)
    try:
        previous=0
        for row in rows:
            state=pilot.advance(row['t']-previous);previous=row['t']
            assert state[0]==pytest.approx(row['t'],abs=.0001)
            assert state[1:4]==pytest.approx([row['north_m'],row['east_m'],row['down_m']],abs=.002)
            if row.get('actuator_observation'):check_identity(row['actuator_observation'],selected)
    finally:pilot.close()


def test_physical_measurements_keep_selected_model_in_live_twin(aircraft,saved):
    import asyncio
    import json
    from communication.external.physical_uam import validate_packet
    from data.ingestion.physical_packets import PhysicalPackets
    from digital_twin.live_twin.uam_sensor_fusion import estimate
    from user_application.apps.physical_uam.console import validate_saved
    from user_application.apps.physical_uam.flight import PhysicalFlight
    from user_application.uam_mission.vehicle_execution import VehiclePilotLibraries
    selected=vehicle_flight_models.for_aircraft(aircraft)
    saved.update(visual_asset_id=aircraft,flight_model=selected.reference())
    sensors=json.loads((ROOT/'digital_twin/model_library/packages/physical_uam_sensors/v1/model.json').read_text(encoding='utf-8'))
    logger=RunLogger(ROOT/'data/workspace','vehicle_binding_physical',{'flight_model':selected.reference()})
    async def exercise():
        flight=PhysicalFlight(VehiclePilotLibraries(ROOT),PhysicalPackets(),sensors,validate_saved(saved),repeat=False)
        try:
            await flight.begin({'saved':validate_saved(saved),'settings':{'repeat':False,'seed':42,'time_mode':'now'}})
            for index in range(120):
                flight.state=await flight.native(.5)
                flight.flight_elapsed=flight.state['physics_time_s']
                utc=flight.sensor_epoch+flight.flight_elapsed
                phase=flight.route.phases[flight.state['phase_index']].stage
                flight.samples=flight.sensors.sample(flight.state,flight.flight_elapsed,utc,phase)
                flight.emit(utc,phase,utc)
                if not flight.pending:continue
                _,packet=flight.pending.pop()
                packet=json.loads(json.dumps(packet));validate_packet(packet,utc+.1)
                entity=estimate({'packet':packet,'received_time':utc+.1,'continuity':1},utc+.1)
                assert entity.derivation=='estimated' and entity.visual_asset_id==aircraft
                obs=entity.actuator_observation
                assert (obs.mass_kg,obs.controller_id,len(obs.tilts))==(selected.mass_kg,selected.controller_id,selected.tilt_count)
                check_identity(packet['sensors']['vehicle']['values']['actuator_observation'],selected)
                logger.log('observation','Physical sensors and Live Twin identity',data=packet)
            assert not flight.state['grounded']
        finally:flight.close_pilot()
    try:asyncio.run(exercise());logger.finish('passed')
    except BaseException as exc:logger.finish('failed',str(exc));raise
    finally:print('PHYSICAL_RUN='+str(logger.run_dir))


def test_operating_speed_and_ap_requests_are_not_clipped_to_tested_speeds(aircraft):
    from user_application.uam_mission.vehicle_execution import VehiclePilotLibraries
    built=plan(visual_asset_id=aircraft)
    speed=built['aircraft']['cruise_speed_mps']
    assert speed==pytest.approx(130*.514444)
    selected=vehicle_flight_models.for_plan(built)
    m=manual_for_plan(0,built)
    try:
        for _ in range(450):m.step(.13,steps=25)
        m.step(1,wing=True,steps=25)
        obs=m.actuator_observation()
        assert obs['manual_operating_speed_mps']==pytest.approx(speed)
        assert obs['commanded_speed_mps']==pytest.approx(speed)
        before=m.step(steps=0)
        m.guidance(True,0,before[3],90)
        assert m.step(steps=0)==before
        m.step(1,wing=True,steps=25)
        assert m.actuator_observation()['commanded_speed_mps']==90
    finally:m.close()
    pilot=VehiclePilotLibraries(ROOT).for_model(selected.id).create(
        [(0,0,-30,2,0,1.5),(2000,0,-30,speed,1,60),(2000,0,0,2,0,1.5)],0,0)
    try:assert pilot.advance(.1)[0]>0
    finally:pilot.close()
