"""A day as the session puts it together asks nothing of Python while it flies, and Python code beside it goes on undisturbed."""
import json
import struct
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from communication.python.native_pilot import NativePilotLibrary
from data.terrain.local_dem import LocalDem
from engine.simulation import decision_policy
from models.operations_buildings import OperationsBuildings
from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from tests.native_parity.day import compose

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def terrain(tmp_path):
    """Twelve metres everywhere between 126 and 128 degrees east, 37 and 38 north."""
    (tmp_path/'ground.bin').write_bytes(struct.pack('<6561f', *[12.]*6561))
    (tmp_path/'geoid.bin').write_bytes(struct.pack('<4f', 20, 20, 20, 20))
    grid = dict(dtype='float32', nodata=-9999)
    (tmp_path/'manifest.json').write_text(json.dumps(dict(
        schema_version=1, vertical_datum='egm96',
        tiles=[dict(grid, file='ground.bin', width=81, height=81, west=126, north=38, dx=.025, dy=.0125, bounds=[126, 37, 128, 38])],
        geoid=dict(grid, file='geoid.bin', width=2, height=2, west=125, north=39, dx=4, dy=3))))
    return OperationsElevation(None, LocalDem(tmp_path))


@pytest.fixture
def engine(terrain):
    def given(arguments):
        schedule, ports, policy = arguments['schedule'], arguments['vertiports'], decision_policy.defaults()
        names = {row['aircraft_id'] for row in sorted(schedule['aircraft'], key=lambda row: row['first_off_block_s'])[:3]}
        rows = {name: [row for row in schedule[name] if row['aircraft_id'] in names] for name in ('aircraft', 'flights')}
        return {**arguments, 'schedule': {**schedule, **rows}, 'policy': policy, 'elevation': terrain,
                'obstacles': OperationsBuildings(ROOT/'data/simulation/operations_buildings.zip', ports),
                'pilots': ScenarioPilots(NativePilotLibrary(), workers=2, policy=policy['pilot'])}
    engine = compose(ROOT, SimpleNamespace(given=given))  # with ground control and port operators, as the session does
    yield engine
    engine.close()


def test_a_day_flies_while_a_thread_of_python_computes_without_a_pause(engine):
    assert engine._python_parts() == []
    engine.advance_playback(engine.time_s + 160.)
    assert engine._python_parts() == [] and any(aircraft.pilot_active for aircraft in engine.aircraft.values())
    monitor, began, until = engine.psu.resource_monitor, engine.time_s, engine.time_s + 10.
    flying = threading.Thread(target=engine.advance_playback, args=(until,))
    usual = sys.getswitchinterval()
    # From here on whoever has the lock of Python keeps it until he gives it back himself, and this thread does not: a tick that
    # asked for it would wait until the counting is over.
    sys.setswitchinterval(1000.)
    try:
        flying.start()
        counted, patience = 0, time.perf_counter() + 60.
        while monitor.now_s < until - .1 and time.perf_counter() < patience:
            counted += 1
        reached = monitor.now_s
    finally:
        sys.setswitchinterval(usual)
        flying.join()
    assert reached >= until - .1 and counted > 1000, f'{reached - began:.1f} s flown while {counted} were counted'
    assert engine.time_s == until and not any(aircraft.failed for aircraft in engine.aircraft.values())
