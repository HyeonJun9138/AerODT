"""Which compiled aircraft a cockpit or a tool flies when nobody names one: always the same, or none."""
import pytest

from communication.python import native_pilot
from communication.python.manual_runtime import standard_library
from communication.python.native_model_artifacts import model_folder


@pytest.mark.parametrize('kind, variable, search', [
    ('manual', 'AERODT_UAM_MANUAL_LIBRARY', standard_library), ('pilot', 'AERODT_UAM_PILOT_LIBRARY', native_pilot._native.standard_library)])
def test_another_aircraft_never_flies_in_place_of_the_missing_one(tmp_path, monkeypatch, kind, variable, search):
    for name in (variable, 'AERODT_NATIVE_MODEL_DIRECTORY'):
        monkeypatch.delenv(name, raising=False)
    folder = model_folder(tmp_path)
    ending = '.dll' if (folder.parent.parent.name.startswith('windows')) else '.so'
    start = '' if ending == '.dll' else 'lib'
    wanted = f'{start}aerodt_uam_{kind}_conventional1600{ending}'
    for place in (folder, folder.parent, folder/'flight_weather_v1', folder/'practice_wind_v1'):
        place.mkdir(parents=True, exist_ok=True)
        for variant in ('v12', 'v9', 'v3'):
            (place/f'{start}aerodt_uam_{kind}_{variant}{ending}').touch()
        if place != folder:
            (place/wanted).touch()
    with pytest.raises(ValueError, match=f'빌드, 배포하세요: {wanted}'):
        search(tmp_path)
    (folder/wanted).touch()
    assert search(tmp_path) == folder/wanted
    monkeypatch.setenv(variable, '')
    assert search(tmp_path) == folder/wanted
    monkeypatch.setenv(variable, 'other.dll')
    assert str(search(tmp_path)) == 'other.dll'
