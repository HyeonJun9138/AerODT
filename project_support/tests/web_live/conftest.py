import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

# No test asks CelesTrak. The app's defaults turn the provider on, and a test
# that builds the app without naming its sources would otherwise send a real
# request from this address (application.create_app, AERODT_CELESTRAK). A
# server a test starts as a child process inherits it.
import os
os.environ.setdefault("AERODT_CELESTRAK", "off")


import pytest


@pytest.fixture
def legacy_manual_model(monkeypatch):
    """Old response regressions explicitly select the preserved 10 kg DLL."""
    preset = 'windows-release' if sys.platform == 'win32' else 'linux-release'
    name = 'aerodt_uam_manual_v12.dll' if sys.platform == 'win32' else 'libaerodt_uam_manual_v12.so'
    path = ROOT / 'project_support/build/aerodt' / preset / 'bin' / name
    assert path.is_file(), f'Build the legacy manual regression library: {path}'
    monkeypatch.setenv('AERODT_UAM_MANUAL_LIBRARY', str(path))
