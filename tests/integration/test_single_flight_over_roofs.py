"""A single flight leaves and reaches its decks over the roofs beside its way (ADR 20270101_single_flight_heights)."""
import copy

import pytest

from models import flight_plan
from solutions.aam.integrated_operations.mission.flight_planning import FlightPlanning
from tests.web_live.test_flight_plan import NETWORK, VERTIPORTS

REQUEST = {"from_vertiport": "VP1", "to_vertiport": "VP2", "passengers": 2}
GROUND_M = 20.0


def flat(longitude, latitude):
    """The same ground everywhere, as the elevation of the operations answers: a height and how far it can be trusted."""
    return GROUND_M, 1.0


class Tower:
    """One building, `top` metres high, that stands at `share` of the straight way from one place to another."""

    def __init__(self, near, far, share, top):
        self.at = tuple(a + (b - a) * share for a, b in zip(near[:2], far[:2]))
        self.top = top

    def top_agl(self, latitude, longitude, radius_m):
        away = max(abs(latitude - self.at[1]) * 111_000, abs(longitude - self.at[0]) * 88_000)
        return self.top if away <= radius_m else 0.0


def planning(obstacles=None):
    records, network = copy.deepcopy(VERTIPORTS), copy.deepcopy(NETWORK)
    more = {} if obstacles is None else {"elevation": flat, "obstacles_for": lambda ports: obstacles}
    return FlightPlanning(vertiports=lambda: records, network=lambda: network, plans=None, **more)


def path(plan, stage):
    return next(leg["path"] for leg in plan["legs"] if leg["stage"] == stage)


def heights(plan):
    """How high the flight hovers over the two decks: the ends of its vertical legs and the ways that follow and lead there."""
    return (path(plan, "takeoff")[-1][2], path(plan, "climb")[0][2]), (path(plan, "descent")[-1][2], path(plan, "landing")[0][2])


def test_a_way_with_low_roofs_is_the_plan_as_it_was():
    plain = planning().build(REQUEST)
    climb = path(plain, "climb")
    assert planning(Tower(climb[0], climb[-1], 0.2, 25.0)).build(REQUEST) == plain


@pytest.mark.parametrize("stage, end", [("climb", 0), ("descent", 1)])
def test_a_tower_beside_a_deck_raises_the_hover_on_that_side_only(stage, end):
    plain = planning().build(REQUEST)
    way = path(plain, stage)
    near, far = (way[0], way[-1]) if end == 0 else (way[-1], way[0])
    raised = planning(Tower(near, far, 0.2, 160.0)).build(REQUEST)
    before, after = heights(plain), heights(raised)
    assert after[1 - end] == before[1 - end]
    assert after[end][0] == after[end][1] > before[end][0] + 50
    assert after[end][0] % 5 == 0
    # Past the tower it is at least thirty metres over the roof, and the route itself stays where it is.
    here = after[end][0] + (far[2] - after[end][0]) * 0.2
    assert here >= 160.0 + 30.0 - GROUND_M
    assert path(raised, "cruise") == path(plain, "cruise")
    assert raised["totals"]["duration_s"] > plain["totals"]["duration_s"]


def test_a_plan_without_a_survey_is_built_by_the_model_alone():
    records = copy.deepcopy(VERTIPORTS)
    request = flight_plan.validate_request(REQUEST, flight_plan.plan_options(records, NETWORK))
    assert planning().build(REQUEST) == flight_plan.build_plan(request, records, NETWORK)
