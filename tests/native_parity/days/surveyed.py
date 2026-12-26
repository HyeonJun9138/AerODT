"""The operator's day over real ground and between real buildings, without flight models.

The terrain package is large and not in the repository. When this folder has none, it is taken from the whole program (places.py)."""
from pathlib import Path

from places import WHOLE

SCHEDULE = 'real'
MINUTES = 10
OWN = Path(__file__).resolve().parents[3]
DATA = OWN if (OWN/'data/workspace/terrain/fabdem_v1_2/package/manifest.json').is_file() else WHOLE


def given(arguments):
    from data.terrain.local_dem import LocalDem
    from models.operations_buildings import OperationsBuildings
    from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation
    ground = OperationsElevation(None, LocalDem(DATA/'data/workspace/terrain/fabdem_v1_2/package'))
    return {**arguments, 'elevation': ground,
            'obstacles': OperationsBuildings(DATA/'data/simulation/operations_buildings.zip', arguments['vertiports'])}
