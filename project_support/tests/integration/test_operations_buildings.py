from array import array
import json
import sys
from zipfile import ZipFile

from digital_twin.model_library.operations_buildings import OperationsBuildings, TILE_SIZE


def test_complete_cells_seams_and_relocated_deck(tmp_path):
    archive = tmp_path / "buildings.zip"
    col, row = 12700, 3750
    lon, lat = 127.005, 37.505
    host = [[lon-.0001,lat-.0001], [lon+.0001,lat-.0001],
            [lon+.0001,lat+.0001], [lon-.0001,lat+.0001]]
    index = 32 * TILE_SIZE + 32
    with ZipFile(archive, "w") as out:
        for x in (col, col+1):
            grid = array("H", [0]) * TILE_SIZE**2
            if x == col+1:
                grid[32*TILE_SIZE] = 723
            if sys.byteorder != "little":
                grid.byteswap()
            out.writestr(f"{x}_{row}.bin", grid.tobytes())
        out.writestr("manifest.json", json.dumps(dict(version=1,tile_size=TILE_SIZE,
            cells=[[col,row],[col+1,row]], hosts={f"{col}_{row}":[[833,host,[index]]]})))
    port = dict(latitude=lat, longitude=lon, layout=dict(platform=dict(
        corners_m=[[-5,-5],[5,-5],[5,5],[-5,5]])))
    occupied = OperationsBuildings(archive, [port])
    assert occupied.top_agl(lat+.00001, lon+.00001, 0) == 0
    assert occupied.top_agl(lat+.00001, 127.00998, 10) == 72.3
    assert occupied.top_agl(lat+.00001, 127.01998, 10) is None
    moved = OperationsBuildings(archive, [dict(port,longitude=lon+.003)])
    assert moved.top_agl(lat+.00001, lon+.00001, 0) == 83.3
    assert occupied.top_agl(lat+.00001, lon+.00001, 0) == 0
