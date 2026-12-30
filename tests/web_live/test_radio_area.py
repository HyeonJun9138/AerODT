from concurrent.futures import ThreadPoolExecutor
import gzip
import json
from pathlib import Path
import shutil
from xml.etree import ElementTree as ET

import pytest

from data.terrain.radio_area import AREAS, RadioAreas, validate_custom_area


WORKSPACE = Path(__file__).resolve().parents[2] / "data" / "workspace"


def test_clean_workspace_lists_real_extents_and_installation_command(tmp_path):
    areas = RadioAreas(tmp_path)
    catalog = areas.catalog()
    assert [row["id"] for row in catalog] == ["yeouido_island", "yeouido", "namsan", "ulsan_ujeong"]
    for row in catalog:
        assert row["available"] is False and row["bounds"] == list(AREAS[row["id"]][2])
        assert row["import_command"].endswith("--area " + row["id"])
    with pytest.raises(FileNotFoundError, match="import_radio_area"):
        areas.get("yeouido")
    with pytest.raises(KeyError):
        areas.get("../unrelated")


@pytest.mark.parametrize("changes", [
    {"schema_version": 3}, {"cols": True}, {"bounds": [1, 2, 3, 4]},
    {"building_m": [0, 1, 0, -2]}, {"terrain_m": [12, None, 2]}, {"terrain_m": [1, 2, 3, "12"]},
])
def test_invalid_local_grid_is_rejected(tmp_path, changes):
    areas = RadioAreas(tmp_path)
    areas.directory.mkdir(parents=True)
    package = {"id": "yeouido", "schema_version": 1, "cols": 2, "rows": 2,
               "bounds": list(AREAS["yeouido"][2]), "building_m": [0, 20, 3, None],
               "terrain_m": [20, 22, -1, None]}
    (areas.directory / "yeouido.json").write_text(json.dumps({**package, **changes}))
    with pytest.raises(ValueError):
        areas.get("yeouido")


@pytest.fixture
def importer():
    pytest.importorskip("rasterio")
    pytest.importorskip("shapely", minversion="2")
    from solutions.aam.integrated_operations.mission import radio_area_import
    return radio_area_import


def test_grid_preserves_holes_height_basis_cell_intersection_and_north_first(importer):
    from shapely.geometry import Polygon, box

    assert importer.roof_height({"height": "10 ft", "building:levels": "5"}) == (3.05, "tag")
    assert importer.roof_height({"height": "20 m"}) == (20, "tag")
    assert importer.roof_height({"height": "unconfirmed", "building:levels": "2"}) == (6, "levels")
    assert importer.roof_height({"height": "-2", "building:levels": "0"}) == (None, "unknown")
    shell = box(.55, 3.55, 3.45, 6.45)
    poly = Polygon(shell.exterior.coords, [box(1.4, 4.4, 2.6, 5.6).exterior.coords])
    roofs = [(poly, 40), (box(3.1, 5.9, 3.2, 6.2), 77), (box(1.9, .9, 2.1, 1.1), None)]
    grid = importer.obstacle_grid(roofs, (0, 0, 7, 7), 8, 8)
    assert grid[1*8 + 3] == 77 and grid[1*8 + 1] == 40
    assert grid[2*8 + 2] == 0  # Entire cell fits in the courtyard.
    assert grid[6*8 + 2] is None and grid[0] == 0
    assert importer.obstacle_grid([], (0, 0, 7, 7), 8, 8) == [None]*64


def test_building_relation_joins_split_outer_ways_and_preserves_courtyard(importer):
    root = ET.Element("osm")
    for number, (x, y) in enumerate([(0, 0), (0, 4), (4, 4), (4, 0), (1, 1), (3, 1), (3, 3), (1, 3)], 1):
        ET.SubElement(root, "node", id=str(number), lon=str(x), lat=str(y))
    for key, refs in [("1", (1, 2, 3)), ("2", (3, 4, 1)), ("3", (5, 6, 7, 8, 5))]:
        way = ET.SubElement(root, "way", id=key)
        for ref in refs:
            ET.SubElement(way, "nd", ref=str(ref))
    relation = ET.SubElement(root, "relation", id="4")
    for k, v in {"type": "multipolygon", "building": "yes", "building:levels": "2"}.items():
        ET.SubElement(relation, "tag", k=k, v=v)
    for key, role in (("1", "outer"), ("2", "outer"), ("3", "inner")):
        ET.SubElement(relation, "member", type="way", ref=key, role=role)
    outlines, roofs, roads, skipped = importer.osm_features(root, (-1, -1, 5, 5))
    assert len(outlines) == 1 and len(outlines[0]["rings"]) == 2
    assert outlines[0]["id"] == "relation/4" and outlines[0]["basis"] == "levels"
    assert roofs[0][0].area == 12 and roofs[0][1] == 6 and roads == [] and skipped == 0
    ET.SubElement(relation, "member", type="way", ref="88", role="outer")
    with pytest.raises(ValueError, match="Incomplete"):
        importer.osm_features(root, (-1, -1, 5, 5))


def test_real_yeouido_offline_regeneration_uses_ellipsoidal_ground_and_tagged_roofs(importer, tmp_path, monkeypatch):
    source = RadioAreas(WORKSPACE)
    cache = source.directory / "sources" / "yeouido"
    if not cache.is_dir() or not (source.directory / "yeouido.json").exists():
        pytest.skip("Install the real study using python -m tools.import_radio_area")
    dest = RadioAreas(tmp_path)
    shutil.copytree(cache, dest.directory / "sources" / "yeouido")
    def unexpected_fetch(*_args, **_kwargs):
        pytest.fail("Rebuilding from the source cache made a network request")
    monkeypatch.setattr(importer, "fetch_terrain_window", unexpected_fetch)
    monkeypatch.setattr(importer, "overture_release", unexpected_fetch)
    monkeypatch.setattr(importer, "overture_tiles", unexpected_fetch)
    actual = importer.build(tmp_path, "yeouido")
    assert actual == dest.get("yeouido") == source.get("yeouido")
    assert actual["sources"]["terrain"]["vertical_datum"] == "WGS84 ellipsoid"
    assert len(actual["sources"]["buildings"]["snapshot"]["sha256"]) == 64
    assert min(actual["terrain_m"]) > 15 and max(actual["terrain_m"]) < 100
    assert len(actual["outlines"]) > 200 and len(actual["roads"]) > 40
    assert actual["sources"]["buildings"]["counts"]["tag"] > 100
    assert max(value for value in actual["building_m"] if value is not None) >= 280
    assert 0 in actual["building_m"] and actual["sources"]["buildings"]["unknown_cells"] == actual["building_m"].count(None)
    small = (126.925, 37.524, 126.934, 37.531)
    cached = importer.native_window(tmp_path, dest.directory / "sources" / "small", "gedtm30_v20250619.tif",
                                    importer.DTM, small)
    assert cached.read_bytes() == (cache / "gedtm30_v20250619.tif").read_bytes()


@pytest.mark.parametrize("key,name,bounds", [
    ("../other", "서울", AREAS["yeouido"][2]), ("aux", "서울", AREAS["yeouido"][2]),
    ("yeouido", "서울", AREAS["yeouido"][2]), ("custom", "", AREAS["yeouido"][2]),
    ("custom", "line\nbreak", AREAS["yeouido"][2]), ("custom", "서울", [126, 37, float("nan"), 37.01]),
    ("custom", "서울", [126, 37, 126.01, 37]), ("custom", "서울", [1, 1, 1.0001, 1.001]),
    ("custom", "서울", [1, 1, 10, 10]), ("custom", "서울", [1, 85, 1.01, 85.01]),
])
def test_import_rejects_unusable_or_unsafe_custom_spec(key, name, bounds):
    with pytest.raises(ValueError):
        validate_custom_area(key, name, bounds)


def test_two_concurrent_custom_imports_preserve_study_extent_and_publish_one_complete_grid(tmp_path):
    areas = RadioAreas(tmp_path)
    extents = [list(AREAS[row][2]) for row in ("yeouido", "namsan")]
    packages = [{"id": "custom", "name": f"Site {i}", "schema_version": 1, "rows": 2, "cols": 2,
                 "bounds": b, "terrain_m": [float(i)]*4, "building_m": [0, 12, None, 0]}
                for i, b in enumerate(extents)]

    def attempt(package):
        try:
            areas.install_custom(package)
            return package
        except ValueError as exc:
            assert "different extent" in str(exc)

    with ThreadPoolExecutor(max_workers=2) as pool:
        winners = [p for p in pool.map(attempt, packages) if p]
    assert len(winners) == 1 and areas.get("custom") == winners[0]
    catalog = next(r for r in areas.catalog() if r["id"] == "custom")
    assert catalog["bounds"] == winners[0]["bounds"] and catalog["name"] == winners[0]["name"]
    assert "terrain_m" not in catalog and catalog["available"] is True
    with pytest.raises(ValueError, match="heights"):
        areas.install_custom({**winners[0], "terrain_m": []})
    assert areas.get("custom") == winners[0]


def test_a_map_view_is_fetched_once_for_all_workspaces_of_this_computer(importer, tmp_path, monkeypatch):
    key, bounds, built = "view_0123456789abcdef", [126.90, 37.51, 126.954, 37.548], []

    def build(workspace, area_id, *, name, bounds, **_):
        built.append(workspace)
        area = {"id": area_id, "name": name, "schema_version": 1, "rows": 2, "cols": 2, "bounds": list(bounds),
                "terrain_m": [1.0]*4, "building_m": [0, 12, None, 0]}
        RadioAreas(workspace).install_custom(area)
        return area

    monkeypatch.setattr(importer, "build", build)
    host, first, second = (tmp_path / name for name in ("host", "first", "second"))
    one = importer.prepare_area(first, key, "View", bounds, shared=host)
    two = importer.prepare_area(second, key, "View", bounds, shared=host)
    assert built == [first] and one == two == RadioAreas(second).get(key)


def test_public_overture_height_and_missing_height_survive_offline_tile_replay(importer, tmp_path, monkeypatch):
    mvt = pytest.importorskip("mapbox_vector_tile")
    from communication.external.geospatial.radio_geodata import tile_lonlat
    x, y = 13_968, 6_348
    west, north = tile_lonlat(x, y)
    east, south = tile_lonlat(x+1, y+1)
    def feature(key, left, props):
        return {"properties": {"id": key, **props}, "geometry": {"type": "Polygon", "coordinates": [
            [[left, 90], [left+70, 90], [left+70, 160], [left, 160], [left, 90]]]}}
    blob = mvt.encode({"name": "building", "features": [
        feature("a", 40, {"height": 22, "@height_source": "OpenStreetMap"}),
        feature("b", 160, {"height": 10, "@height_source": "estimated"}),
        feature("c", 280, {})]}, default_options={"y_coord_down": True})
    monkeypatch.setattr(importer, "overture_release", lambda: "2026-12-16.0")
    monkeypatch.setattr(importer, "overture_tiles", lambda b, release: [("buildings", x, y, gzip.compress(blob))])
    shapes, roads, meta = importer.overture_features(tmp_path, (west, south, east, north))
    assert {(s["basis"], s["height_m"]) for s in shapes} == {("tag", 22), ("source", 10), ("unknown", None)}
    assert all((s["rings"][0][0][1] > (north+south)/2) for s in shapes)
    assert meta["provider"] == "overture" and meta["license"] == "ODbL 1.0" and roads == []
    assert meta["snapshot"]["version"] == "2026-12-16.0" and meta["snapshot"]["url"].endswith("/tiles/2026-12-16.0/")
    # Made again when that release is long gone: from the tiles that were kept.
    for name in ("overture_release", "overture_tiles"):
        monkeypatch.setattr(importer, name, lambda *_: pytest.fail("cache miss"))
    assert (shapes, roads, meta) == importer.overture_features(tmp_path, (west, south, east, north))


def test_the_newest_overture_release_is_taken_because_older_ones_are_removed(monkeypatch):
    from io import BytesIO
    from communication.external.geospatial import radio_geodata
    listing = "<ListBucketResult><Prefix>tiles/</Prefix>{}</ListBucketResult>"
    folder = "<CommonPrefixes><Prefix>tiles/{}/</Prefix></CommonPrefixes>"
    answers = [listing.format("".join(map(folder.format, ("2026-12-16.0", "2026-12-16.1", "2026-11-18.0", "notes")))), listing.format("")]
    asked = []
    monkeypatch.setattr(radio_geodata, "urlopen", lambda req, timeout: asked.append(req.full_url) or BytesIO(answers.pop(0).encode()))
    assert radio_geodata.overture_release() == "2026-12-16.1"
    with pytest.raises(OSError, match="no release"):
        radio_geodata.overture_release()
    assert all("prefix=tiles/" in url for url in asked) and len(asked) == 2
    assert radio_geodata.overture_url("2026-12-16.1").endswith(".amazonaws.com/tiles/2026-12-16.1/")


def test_surface_fallback_omits_roof_cells_to_avoid_counting_buildings_twice(importer, tmp_path, monkeypatch):
    bounds = [127, 37, 127.01, 37.01]
    outlines = [{"basis": "tag", "height_m": 20, "rings": [[
        [127.004, 37.004], [127.006, 37.004], [127.006, 37.006], [127.004, 37.006],
        [127.004, 37.004]]]}]
    monkeypatch.setattr(importer, "building_vectors", lambda *a: (outlines, [], {"note": "test"}))
    monkeypatch.setattr(importer, "terrain_grid",
                        lambda *a: ([52.] * 81**2, {"surface_fallback": True, "note": "surface"}))
    result = importer.prepare("example", "test", "test", bounds, tmp_path, tmp_path, None, None)
    center = 81*40 + 40
    assert result["building_m"][center] == 20 and result["terrain_m"][center] is None
    assert result["building_m"][0] == 0 and result["terrain_m"][0] == 52
    assert result["sources"]["terrain"]["unknown_cells"] > 0
