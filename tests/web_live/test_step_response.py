"""The reading of a commanded step (C++), against curves whose answer is known on paper."""
import math

import pytest

from solutions.aam.aircraft_analysis import step_response


def answer(omega=2., damping=.5, change=3., begins=1., ends=30., step=.01, back=None):
    """The unit step of a second order system, scaled: time, flown, commanded."""
    ring = omega * math.sqrt(1 - damping**2)
    rows = []
    for i in range(int(ends / step) + 1):
        t = i * step
        late = t - begins
        flown = 0. if late <= 0 else change * (1 - math.exp(-damping * omega * late) * (math.cos(ring * late) + damping * omega / ring * math.sin(ring * late)))
        rows.append([t, flown, (0. if back is not None and t >= back else change) if t >= begins else 0.])
    return rows


@pytest.mark.parametrize("change", [3., -3.])
@pytest.mark.parametrize("damping", [.3, .5, .7])
def test_overshoot_and_times_of_a_second_order_answer(damping, change):
    read = step_response.read(answer(damping=damping, change=change))
    assert read["overshoot_pct"] == pytest.approx(100 * math.exp(-math.pi * damping / math.sqrt(1 - damping**2)), abs=.05)
    ring = 2 * math.sqrt(1 - damping**2)
    curve = [(1 - math.exp(-damping * 2 * t) * (math.cos(ring * t) + damping * 2 / ring * math.sin(ring * t)), t) for t in (i * 1e-4 for i in range(300000))]
    assert read["rise_s"] == pytest.approx(next(t for share, t in curve if share >= .9), abs=.02)
    assert read["settling_s"] == pytest.approx(max(t for share, t in curve if abs(share - 1) > .05), abs=.02)


def test_the_next_command_ends_the_reading():
    # It still swings by more than 5 % when the target goes back: how long it takes to stay is not known.
    read = step_response.read(answer(damping=.1, back=3.))
    assert read["settling_s"] is None and read["rise_s"] is not None


def test_nothing_to_read_where_nothing_was_commanded():
    assert step_response.read([[t / 10, 0., 0.] for t in range(50)]) is None
    assert step_response.read([]) is None
    assert step_response.of_scenes([{"case": "gust", "plot": answer()}]) is None


def test_both_sides_of_a_study():
    pair = {"case": "step", "before": {"case": "step", "plot": answer(damping=.3)}, "after": {"case": "step", "plot": answer(damping=.7)}}
    read = step_response.of_study({"comparisons": [{"case": "gust", "before": {"case": "gust", "plot": []}, "after": {"case": "gust", "plot": []}}, pair]})
    assert read["before"]["overshoot_pct"] > read["after"]["overshoot_pct"] > 0
    assert step_response.of_study({}) == {"before": None, "after": None}
