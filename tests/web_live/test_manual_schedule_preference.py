import pytest
from solutions.aam.integrated_operations.mission import plan_generation
from tests.web_live.test_plan_generation import request, vertiports, network


def test_generator_validates_manual_filters_and_leaves_disabled_request_ordinary():
    result = plan_generation.validate_request(request(manual={'want': True, 'seats': '6', 'vertiport': 'VP1'}))
    assert result['manual_preference'] == {'seats': 6, 'vertiport': 'VP1'}
    assert plan_generation.validate_request(request())['manual_preference'] is None
    for manual in [{'want': True, 'seats': '9'}, {'want': True, 'vertiport': 'missing'}]:
        with pytest.raises(plan_generation.GenerationError):
            plan_generation.validate_request(request(manual=manual))


def test_generator_passes_preference_through_demand_routes_and_dispatch():
    asked = plan_generation.validate_request(request(manual={'want': True, 'seats': '6', 'vertiport': 'VP1'}))
    result = plan_generation.generate(asked, vertiports=vertiports, network=network)
    first = result['answer']['flights'][0]
    assert first['seat_capacity'] == 6
    assert first['origin_vertiport_id'] == 'VP1'
    assert first['off_block_s'] == 7 * 3600
