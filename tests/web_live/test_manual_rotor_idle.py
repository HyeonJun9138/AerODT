import pytest
pytestmark = pytest.mark.usefixtures("legacy_manual_model")

import math
from communication.python.manual_runtime import ManualRuntime
from communication.python.native_model_artifacts import artifact_path

def run(m, throttle, seconds=2, **axes):
    return [m.step(throttle, steps=25, **axes) for _ in range(round(seconds*10))]

@pytest.mark.parametrize('model', ['kp2a_tiltrotor', 'conventional1600', 'front_tiltrotor_operational',
                                   'joby_tiltrotor', 'amvlab_tiltrotor'])
def test_mission_lever_spools_progressively_to_hover_before_liftoff(model):
    m = ManualRuntime(path=artifact_path('manual', model))
    try:
        rpm = []
        for lever in (0, .02, .05, .09, .10, .102):
            samples = run(m, lever)
            assert all(s[12] and abs(s[3]) < .01 for s in samples)
            rpm.append(samples[-1][11])
        assert rpm[0] == 0 and all(a < b for a, b in zip(rpm, rpm[1:]))
        lift = run(m, .105, 4)
        assert not lift[-1][12] and 0 < -lift[-1][6] < .3
        assert .90 < rpm[-1] / lift[-1][11] <= 1.01
        assert .30 < rpm[1] / lift[-1][11] < .55
    finally:
        m.close()

def test_kp2a_deck_lever_keeps_taxi_and_cutoff():
    m = ManualRuntime(path=artifact_path('manual', 'kp2a_tiltrotor'))
    try:
        taxi = run(m, .09, 5, pitch=-1)[-1]
        assert taxi[12] and 2.98 < math.hypot(*taxi[4:6]) < 3.01
        assert run(m, 0, 4)[-1][11] < .01
    finally:
        m.close()

def test_low_collective_spins_real_rotors_without_lifting_or_moving():
    m=ManualRuntime()
    try:
        previous=0
        for throttle in [.01,.02,.05,.09,.10,.101]:
            s=run(m,throttle)[-1]
            assert s[11]>previous
            assert s[12]==1 and abs(s[3])<.01
            assert math.hypot(*s[4:6])<.01
            previous=s[11]
        assert run(m,0)[-1][11]<.01
    finally:m.close()

def test_rotor_speed_is_continuous_across_ground_assist_boundary():
    m=ManualRuntime()
    try:
        low=run(m,.099)[-1]
        samples=run(m,.101)
        assert all(abs(s[11]-low[11])<3 for s in samples)
        assert samples[-1][11]>low[11]
    finally:m.close()

def test_taxi_with_spinning_rotors_stays_bounded_and_can_lift_off():
    m=ManualRuntime()
    try:
        taxi=run(m,.05,8,pitch=-1)[-1]
        assert 2.98<math.hypot(*taxi[4:6])<3.01
        assert taxi[12]==1 and taxi[11]>0
        up=run(m,.36,8)[-1]
        assert up[12]==0 and up[3]<-5
    finally:m.close()
