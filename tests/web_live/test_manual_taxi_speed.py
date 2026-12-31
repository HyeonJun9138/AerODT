import pytest
pytestmark = pytest.mark.usefixtures("legacy_manual_model")

import math
from communication.python.manual_runtime import ManualRuntime
from communication.python.native_model_artifacts import artifact_path

def test_full_stick_reaches_three_and_diagonal_stays_bounded():
    for roll,pitch in ((0,-1),(1,0),(1,-1)):
        m=ManualRuntime()
        try:
            for _ in range(130):s=m.step(roll=roll,pitch=pitch)
            assert 2.98 <= math.hypot(s[4],s[5]) <= 3.001
            assert s[12] == 1
            for _ in range(130):s=m.step()
            assert math.hypot(s[4],s[5]) < .01
        finally:m.close()


@pytest.mark.parametrize("pedal", [-1, 1])
@pytest.mark.parametrize("pitch", [0, -.4])
def test_kp2a_steers_at_partial_motor_power_and_stops_turning_on_release(pedal, pitch):
    model = ManualRuntime(path=artifact_path("manual", "kp2a_tiltrotor"))
    try:
        model.direct_power(True)
        for _ in range(20):
            state = model.step(.45, pitch=pitch, yaw=pedal, steps=25)
            assert state[12]
        assert 19 < pedal * state[7] < 23
        assert math.hypot(*state[4:6]) == pytest.approx(0 if pitch == 0 else 1.2, abs=.02)
        for _ in range(20):
            stopped = model.step(.45, steps=25)
        assert abs(stopped[7] - state[7]) < 4
        assert math.hypot(*stopped[4:6]) < .01
    finally:
        model.close()


@pytest.mark.parametrize("model_id", ["kp2a_tiltrotor", "amvlab_tiltrotor", "joby_tiltrotor"])
def test_direct_pedal_does_not_steal_lift_but_turns_once_airborne(model_id):
    def lift(pedal):
        model = ManualRuntime(path=artifact_path("manual", model_id))
        try:
            model.direct_power(True)
            for _ in range(2500):
                sample = model.step(.95, yaw=pedal, steps=1)
                if not sample[12]:
                    break
            assert not sample[12]
            for _ in range(30):
                after = model.step(.95, yaw=pedal, steps=25)
            return sample, after
        finally:
            model.close()

    neutral, _ = lift(0)
    pressed, turned = lift(1)
    assert pressed[0] == pytest.approx(neutral[0], abs=.004)
    assert pressed[7] == pytest.approx(neutral[7], abs=.01)
    assert turned[7] > pressed[7] + 1
