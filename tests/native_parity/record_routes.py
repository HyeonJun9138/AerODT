"""Plans of the network for drawn aircraft, kept as inputs of the comparison `route`.

    python tests/native_parity/record_routes.py

The plans come from the program from before the move (places.py); nothing is written there.
"""
import gzip
import os
from pathlib import Path
import pickle
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from places import REFERENCE  # noqa: E402

sys.dont_write_bytecode = True
sys.path[:0] = [str(REFERENCE), str(REFERENCE / 'platform')]
os.chdir(REFERENCE)

from models import flight_plan as fp  # noqa: E402
from models.packages.electric_lab.design import design, presets  # noqa: E402
from tests.web_live.test_flight_plan import NETWORK, VERTIPORTS  # noqa: E402

WEATHER = {'version': 1, 'temperature_c': 31.5, 'pressure_hpa': 1002.25, 'wind_north_mps': -4.0, 'wind_east_mps': 3.5,
           'rain_mm_h': 6, 'snow_water_mm_h': 0}


def main():
    inputs = []
    for number, preset in enumerate(presets()):
        raw = preset['design']
        if not raw['seats'] or raw['cruise_mps'] < 25:
            continue
        visual = dict(id='lab_' + preset['id'], name=raw['name'], electric_design=True, passenger_capacity=raw['seats'],
                      flight_model=dict(id='lab_' + preset['id'], name=raw['name'], engine='electric_6dof', revision=2))
        asked = dict(from_vertiport='VP1', to_vertiport='VP2', passengers=min(2, raw['seats']), visual_asset_id=visual['id'])
        if number % 2:
            asked['flight_weather'] = WEATHER
        request = fp.validate_request(asked, fp.plan_options(VERTIPORTS, NETWORK), electric=visual)
        plan = fp.build_plan(request, VERTIPORTS, NETWORK, electric=visual, design=design(raw))
        inputs.append(('estimate', plan, raw))
        if len([case for case in inputs if case[0] == 'fly']) < 3:
            inputs.append(('fly', plan, raw, 5))
        print(preset['id'], [leg['stage'] for leg in plan['legs']], plan['totals']['duration_s'])
    folder = HERE / 'captured'
    folder.mkdir(exist_ok=True)
    with gzip.open(folder / 'route.pickle.gz', 'wb') as stream:
        pickle.dump(inputs, stream)
    print(len(inputs), 'inputs')


if __name__ == '__main__':
    main()
