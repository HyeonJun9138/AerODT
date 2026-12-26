"""The day of as_the_program.py with C++ between the engine and its pilots, as long as the engine itself is Python.

The reference flies as always.
"""
import importlib.util
from pathlib import Path


def day(name):
    spec = importlib.util.spec_from_file_location(f'day_{name}', Path(__file__).with_name(f'{name}.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


PROGRAM = day('as_the_program')
SCHEDULE, PHYSICAL, MINUTES, act = PROGRAM.SCHEDULE, PROGRAM.PHYSICAL, PROGRAM.MINUTES, PROGRAM.act


def given(arguments, seen_as=None):
    PROGRAM.given(arguments)
    if Path('foundation/native.py').is_file():
        from tests.native_parity.pilots_through_cpp import ThroughCpp
        pilots = arguments['pilots']
        pilots.__class__ = seen_as or type(pilots)
        arguments['pilots'] = ThroughCpp(pilots)
        assert arguments['pilots'].is_python is bool(seen_as)
    return arguments
