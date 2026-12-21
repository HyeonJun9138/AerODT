import json
from project_support.tools.verify_operations_diagnostics import synthetic_source, verify


def test_twenty_thousand_flights_bounded_output_and_finite_metrics():
    source = synthetic_source(20000)
    source['events'].append(dict(source['events'][0]))
    source['events'].append(dict(kind='hold', flight_id='F0', time_s=-1))
    result = verify(source, measure_memory=False)
    assert result['flights'] == 20000
    assert result['diagnostics']['meta']['selected_sorties'] == 20000
    assert len(result['diagnostics']['findings']) <= 100
    assert len(result['diagnostics']['plan_fit']['connections']) <= 100
    assert result['diagnostics']['quality']['counts']['duplicate'] == 1
    assert result['diagnostics']['wait_summary']['ongoing_sorties'] > 0
    json.dumps(result, allow_nan=False)
