import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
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
    from communication.python.native_model_artifacts import artifact_path
    path = artifact_path('manual', 'v12')
    monkeypatch.setenv('AERODT_UAM_MANUAL_LIBRARY', str(path))
