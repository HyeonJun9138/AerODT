"""Locate one explicit compiled model artifact; never substitute a variant."""
import os
from pathlib import Path
import re


def artifact_path(kind, variant, root=None, *, weather=False, practice_wind=False):
    if kind not in ('pilot', 'manual', 'flight_runner') or not re.fullmatch(r'[a-z0-9_]+', variant):
        raise ValueError('Invalid native model artifact')
    root = Path(root) if root else Path(__file__).resolve().parents[2]
    stem = f'aerodt_uam_{kind}_{variant}'
    name = stem + ('.exe' if kind == 'flight_runner' else '.dll') if os.name == 'nt' else (
        stem if kind == 'flight_runner' else f'lib{stem}.so')
    explicit = os.environ.get('AERODT_NATIVE_MODEL_DIRECTORY')
    # Ship weather-capable binaries beside existing handles. A caller's
    # explicit build directory stays authoritative, including for testing.
    bundles = ('vehicle_models/flight_weather_v1', 'vehicle_models', '') if weather else ('vehicle_models', '')
    if practice_wind and kind == 'manual' and not weather:
        bundles = ('vehicle_models/practice_wind_v1', *bundles)
    folders = [Path(explicit)] if explicit else [
        root / 'data/workspace/build/aerodt' / preset / 'bin' / suffix
        for preset in ('windows-release', 'linux-release', 'windows-debug', 'linux-debug')
        for suffix in bundles]
    found = next((folder / name for folder in folders if (folder / name).is_file()), None)
    if found is None:
        raise ValueError(f'flight_model: 선택한 모델의 실행 파일을 빌드, 배포하세요: {name}')
    return found
