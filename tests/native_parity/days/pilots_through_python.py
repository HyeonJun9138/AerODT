"""As pilots_through_cpp.py, with pilots of a class C++ does not know: it asks them through their Python methods."""
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location('day_pilots_through_cpp', Path(__file__).with_name('pilots_through_cpp.py'))
DIRECT = importlib.util.module_from_spec(spec)
spec.loader.exec_module(DIRECT)
SCHEDULE, PHYSICAL, MINUTES, act = DIRECT.SCHEDULE, DIRECT.PHYSICAL, DIRECT.MINUTES, DIRECT.act


def given(arguments):
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    return DIRECT.given(arguments, seen_as=type('Somebodys', (ScenarioPilots,), {}))
