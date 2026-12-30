"""Native regression: operating cruise is physically reachable, not a display scale."""
from contextlib import contextmanager
import json
import math
from pathlib import Path
import shutil

import pytest

from communication.python.manual_runtime import ManualRuntime
from communication.python.native_model_artifacts import artifact_path
from models.compiler.compile_uam_package import compile_package, load_jsonc

pytestmark = pytest.mark.usefixtures("legacy_manual_model")
ROOT = Path(__file__).resolve().parents[2]
PACKAGE = ROOT / 'models/packages/vehicles/air/tiltrotor_uam/aerodt_airtaxi'


@contextmanager
def _airborne(model, *, yaw=0, reference=None, north=0, east=0, climb=8, settle=6):
    # Always load the mission cockpit library explicitly. The legacy model
    # fixture below still covers the original ten-kilogram aircraft.
    weather = None
    if north or east:
        weather = dict(version=1, temperature_c=15., pressure_hpa=1013.25, wind_north_mps=north,
                       wind_east_mps=east, rain_mm_h=0, snow_water_mm_h=0.)
    runtime = ManualRuntime(yaw=yaw, path=artifact_path('manual', model), flight_weather=weather)

    def fly(seconds, throttle=.81, *, wing=True, **axes):
        # 25 native 4 ms physics steps per sample.
        return [runtime.step(throttle, wing=wing, steps=25, **axes) for _ in range(round(seconds * 10))]

    try:
        if reference is not None:
            runtime.operating_speed(reference)
        fly(climb, .26, wing=False)
        fly(settle, .1, wing=False)
        yield runtime, fly
    finally:
        runtime.close()


@pytest.mark.parametrize('model', [
    'kp2a_tiltrotor', 'joby_tiltrotor', 'amvlab_tiltrotor',
    'front_tiltrotor_operational', 'conventional1600',
])
@pytest.mark.parametrize('axis', ['yaw', 'roll'])
def test_cruise_reversal_does_not_have_to_unwind_a_sustained_turn(model, axis):
    """Fly the real mission cockpit libraries. The pilot turns right across north,
    turns left without waiting to level, then lets go while still turning."""
    def course_change(samples):
        def course(s):
            return math.degrees(math.atan2(s[5], s[4]))
        return math.remainder(course(samples[-1]) - course(samples[0]), 360)

    with _airborne(model, yaw=350) as (_, fly):
        start = fly(75)[-1]
        assert start[10] > 70 and not start[12]
        right = fly(18, **{axis: 1})
        left = fly(18, **{axis: -1})
        neutral = fly(6)
        # The stick asks for bank through the controller. Allow for the time
        # it takes to roll through level and for the track to follow the bank.
        assert course_change(right) > 7
        assert left[4][9] < right[-1][9] - .3
        assert left[14][9] < 0
        assert course_change(left[15:25]) < -.1
        assert course_change(left) < -7
        assert abs(course_change(neutral[25:])) < 1
        assert abs(neutral[-1][9]) < 1
        assert min(s[10] for s in right + left + neutral) > start[10] - 10
        assert max(abs(s[3] - start[3]) for s in right + left + neutral) < 3


def test_turn_reversal_and_rotor_restart_do_not_depend_on_step_batch_size():
    # The cockpit splits elapsed time into calls of 1..25 physics steps.
    # Replay the same command edges on the same ticks with uneven calls.
    def replay(batches):
        samples = []
        with _airborne('kp2a_tiltrotor', reference=66.878, yaw=350, east=4) as (runtime, fly):
            assert fly(85)[-1][10] > 89.95
            for yaw, wing, tenths in [(1, True, 180), (-1, True, 15), (0, True, 40), (0, False, 48)]:
                for _ in range(tenths):
                    for count in batches:
                        state = runtime.step(.81 if wing else .1, yaw=yaw, wing=wing, steps=count)
                    samples.append((state, runtime.actuator_observation()['rotors']))
        return samples

    uniform = replay((25,))
    assert uniform[179][0][9] > 1 and uniform[194][0][9] < -1
    assert uniform == replay((1, 7, 3, 12, 2))


@pytest.mark.parametrize('model,reference,tailwind', [
    ('kp2a_tiltrotor', 66.878, 10),
    ('front_tiltrotor_operational', 40, 0),
])
def test_partial_conversion_retains_steering_when_deceleration_is_limited(model, reference, tailwind):
    # The bottom of the keyboard's cruise lever range. A saturated
    # longitudinal trim used to divide the lateral request by 256 as well.
    with _airborne(model, reference=reference, north=tailwind) as (_, fly):
        start = fly(78, .65**2)[-1]
        assert 10 < start[10] < 80
        right = fly(18, .65**2, yaw=1)
        left = fly(18, .65**2, yaw=-1)
        assert right[19][9] > 2
        assert left[19][9] < -2
        assert math.remainder(right[-1][7] - start[7], 360) > 7
        assert math.remainder(left[-1][7] - right[-1][7], 360) < -7
        assert max(abs(s[3] - start[3]) for s in right + left) < 3
        assert max(math.hypot(*s[4:6]) for s in right + left) < reference


@pytest.mark.parametrize('model,reference,bank', [('kp2a_tiltrotor', 66.878, 10), ('conventional1600', 55, 4)])
def test_direct_takeover_rolls_level_before_capturing_the_course(model, reference, bank):
    with _airborne(model, reference=reference) as (runtime, fly):
        level = fly(80)[-1]
        runtime.guidance(True, level[7] + 20, level[3], math.hypot(*level[4:6]))
        assert fly(2.5)[-1][9] > bank
        runtime.guidance(False)
        released = fly(9)
        # Take over in the middle of the bank with the stick centred. A
        # premature course lock commands a second bank in the other direction.
        assert min(s[9] for s in released) > -2
        assert max(abs(s[9]) for s in released[25:]) < 1


def test_releasing_stick_in_wind_does_not_follow_the_drift_indefinitely():
    with _airborne('amvlab_tiltrotor', north=10, reference=40) as (_, fly):
        slow = .65**2
        fly(78, slow)
        fly(18, slow, yaw=1)
        fly(18, slow, yaw=-1)
        release = fly(30, slow)
        course = [math.degrees(math.atan2(s[5], s[4])) for s in release]
        assert abs(math.remainder(course[-1] - course[25], 360)) < 3
        assert all(not s[12] for s in release)


def test_direct_steering_after_a_crosswind_conversion_with_partial_tilt():
    with _airborne('amvlab_tiltrotor', east=7, reference=40, climb=22, settle=7) as (runtime, fly):
        fly(13, yaw=1)
        fly(13, yaw=-1)
        fly(7, roll=1)
        fly(8, roll=-1)
        level = fly(42)[-1]
        runtime.guidance(True, level[7] + 32, level[3], math.hypot(*level[4:6]))
        fly(3)
        runtime.guidance(False)
        left = fly(8, yaw=-1)
        assert left[19][9] < -2
        assert math.remainder(left[-1][7] - left[19][7], 360) < -2
        assert max(abs(s[3] - level[3]) for s in left) < 3


def test_front_tilt_recovers_from_descent_at_full_conversion_in_a_headwind():
    with _airborne('front_tiltrotor_operational', north=-6, climb=16, settle=7) as (_, fly):
        fly(80, 1.)
        level = fly(32)[-1]
        assert level[10] > 89 and abs(level[6]) < .2
        descent = fly(5, pitch=-1)[-1]
        assert descent[6] > 2
        recovered = fly(15)
        assert max(abs(s[8]) for s in recovered) < 20
        assert max(s[3] - descent[3] for s in recovered) < 12
        assert abs(recovered[-1][6]) < .4 and not recovered[-1][12]


def test_manual_recovery_at_partial_tilt_does_not_accelerate_into_a_dive():
    # Reduce cruise speed with a tailwind. The conversion hysteresis leaves
    # the hinges further forward than on a straight acceleration to 36 m/s.
    with _airborne('amvlab_tiltrotor', yaw=335, north=3, east=-2, reference=40, climb=12, settle=5) as (_, fly):
        fly(75, 1.)
        level = fly(32)[-1]
        assert 65 < level[10] < 90
        assert fly(5, pitch=1)[-1][6] < -2
        descent = fly(5, pitch=-1)[-1]
        assert descent[6] > 2
        recovered = fly(16)
        assert max(math.hypot(s[4], s[5]) for s in recovered) < 42
        assert max(s[3] - descent[3] for s in recovered) < 8
        assert abs(recovered[-1][6]) < .4


def test_four_tilt_manual_climb_descent_and_release():
    with _airborne('conventional1600', climb=10) as (_, fly):
        assert fly(70)[-1][10] > 89
        assert fly(7, pitch=1)[-1][6] < -3
        descent = fly(7, pitch=-1)
        assert descent[24][6] > 0
        assert descent[-1][6] > 3
        climb = fly(7, pitch=1)
        assert climb[24][6] < 0
        released = fly(15)
        assert max(abs(s[3] - climb[-1][3]) for s in released) < 6
        assert abs(released[-1][6]) < .25
        assert all(not s[12] for s in descent + climb + released)


def test_kp2a_rear_motors_stop_only_after_conversion_then_restart_for_hover():
    from models.vdt_kp2 import REAR_MOTOR_SCHEDULE

    def shafts():
        rotors = runtime.actuator_observation()['rotors']
        return [rotors[f'Prop_{corner}_actuator'] for corner in ('FL', 'FR', 'RL', 'RR')]

    def on_the_wing():
        front_left, front_right, *rear = shafts()
        assert min(front_left['thrust_n'], front_right['thrust_n']) > 100
        for rotor in rear:
            assert rotor['thrust_n'] < .01
            assert rotor['speed_radps'] < .1

    with _airborne('kp2a_tiltrotor', reference=66.878) as (runtime, fly):
        assert min(r['speed_radps'] for r in shafts()) > 50
        transition = fly(40)[-1]
        assert 0 < transition[10] < 85
        assert min(r['thrust_n'] for r in shafts()[2:]) > 100
        # An interrupted conversion has not stopped either shaft, so the
        # restart delay must not cut lift during this change of direction.
        fly(.3, .1, wing=False)
        assert min(r['thrust_n'] for r in shafts()[2:]) > 100
        cruise = fly(50)[-1]
        assert cruise[10] > 89.95
        on_the_wing()
        for yaw in (1, -1, 0):
            s = fly(12, yaw=yaw)[-1]
            assert s[10] > 89.95 and abs(s[3] - cruise[3]) < 1
            on_the_wing()
        # A speed reduction can need lift even with the switch still set to wing.
        slower = fly(25, .65**2)[-1]
        assert slower[10] < 85 and min(r['thrust_n'] for r in shafts()[2:]) > 1
        assert fly(45)[-1][10] > 89.95
        on_the_wing()
        fly(REAR_MOTOR_SCHEDULE['reverse_throttle_start_s'] - .1, .1, wing=False)
        assert max(r['thrust_n'] for r in shafts()[2:]) < .01
        fly(REAR_MOTOR_SCHEDULE['reverse_throttle_ramp_s'] + 2, .1, wing=False)
        assert min(r['thrust_n'] for r in shafts()[2:]) > 1
        hover = fly(85, .1, wing=False)[-1]
        assert hover[10] < .1 and not hover[12]
        assert math.hypot(*hover[4:7]) < 1
        assert min(r['speed_radps'] for r in shafts()) > 50


def test_full_power_cruise_deceleration_and_return_to_ground():
    runtime = ManualRuntime()
    try:
        assert 'v12' in runtime.path
        for _ in range(100):
            sample = runtime.step(.36)
        for _ in range(900):
            sample = runtime.step(1, pitch=0, wing=True, steps=25)
        assert 78 < math.hypot(sample[4], sample[5]) < 81
        assert abs(sample[6]) < .5
        assert sample[10] > 89
        assert not sample[12]
        for _ in range(250):
            sample = runtime.step(.4, pitch=0, wing=True, steps=25)
        assert 25 < math.hypot(sample[4], sample[5]) < 55
        for _ in range(140):
            sample = runtime.step(.15, steps=25)
        assert sample[10] < 1
        for _ in range(2000):
            sample = runtime.step(0, steps=25)
            if sample[12]:
                break
        assert sample[12] == 1
        assert abs(sample[3]) < .01
    finally:
        runtime.close()

def test_directional_drag_preserves_side_and_vertical_coefficients(tmp_path):
    target = tmp_path/'runtime.cpp'
    compile_package(PACKAGE, target)
    faces = [line for line in target.read_text().splitlines() if 'drag_faces.push_back' in line]
    assert len(faces) == 6
    assert all('.drag_factor = 0.02}' in line for line in faces[:4])
    assert all('.drag_factor = 0.006025' in line for line in faces[4:])

@pytest.mark.parametrize('invalid', [[1,2], [True,.04,.04], [-1,.04,.04], [float('nan'),.04,.04]])
def test_invalid_directional_drag_rejected(tmp_path, invalid):
    package = tmp_path/'package'
    shutil.copytree(PACKAGE, package)
    model = load_jsonc(package/'model.jsonc')
    model['links'][0]['inertial']['aerodynamics']['drag-coefficient-body-xyz'] = invalid
    (package/'model.jsonc').write_text(json.dumps(model))
    with pytest.raises(ValueError, match='drag-coefficient-body-xyz'):
        compile_package(package, tmp_path/'runtime.cpp')

def test_scalar_legacy_package_retains_all_six_faces(tmp_path):
    package = tmp_path/'package'
    shutil.copytree(PACKAGE, package)
    model = load_jsonc(package/'model.jsonc')
    del model['links'][0]['inertial']['aerodynamics']['drag-coefficient-body-xyz']
    (package/'model.jsonc').write_text(json.dumps(model))
    target = tmp_path/'runtime.cpp'
    compile_package(package, target)
    faces = [line for line in target.read_text().splitlines() if 'drag_faces.push_back' in line]
    assert len(faces) == 6
    assert all('.drag_factor = 0.02}' in line for line in faces)
