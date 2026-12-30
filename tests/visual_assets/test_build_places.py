"""What the tool for the ground round the vertiports and under the ways must leave out."""
from collections import Counter
from pathlib import Path
import sys
from types import SimpleNamespace

import pytest

shapely = pytest.importorskip("shapely")
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
places = pytest.importorskip("build_places")
SHAPE, THING = places.SHAPE, places.THING


def test_stadium_footpaths_lamps_and_benches_clear_the_carriageways():
    layout = places.jamsil_roads
    region = places.Region.__new__(places.Region)
    region.lon, region.lat = layout.ORIGIN
    region.mx, region.my = layout.SCALE
    region.shapes, region.things, region.count = [], [], Counter()
    exclusions = []
    places.stadium_approaches(region, exclusions)
    roads = shapely.union_all([shapely.LineString(s.path).buffer(s.width/2) for s in layout.STREETS])
    assert region.count == {"lamp": 42, "bench": 9, "shape soil": 6, "shape path": 5, "shape concrete": 1}
    grass = shapely.union_all([g for k, _, g, _ in region.shapes if k == SHAPE["soil"]])
    for kind, style, line, params in region.shapes:
        if kind == SHAPE["path"]:
            assert style == 8 and grass.distance(line) > params[0]/2 - .05
    for _, _, line, _ in region.shapes:
        assert line.is_valid and not roads.intersects(line)
    for _, _, x, y, *_ in region.things:
        assert roads.distance(shapely.Point(x, y)) > .48
    apron = shapely.Polygon(layout.APRON)
    for kind, _, x, y, turn, length, *_ in region.things:
        if kind == THING["bench"] and x > 0:
            assert apron.contains(shapely.Point(x, y).buffer(length/2))
            assert grass.distance(shapely.Point(x, y)) > .4
    blocked = shapely.union_all(exclusions)
    assert blocked.contains(shapely.Point(87., 115.))
    assert blocked.contains(shapely.Point(140.79, -13.78))
    assert not blocked.contains(shapely.Point(111.5, 147.7))


def test_seoul_bridge_island_stays_inside_the_split_carriageways():
    region = places.Region.__new__(places.Region)
    region.lon, region.lat = 126.920426, 37.52479
    region.mx, region.my = 88409., 110991.
    region.shapes, region.count = [], Counter()
    places.seoul_bridge_island(region)
    (_, _, island, _), (_, _, bed, _) = region.shapes[:2]
    assert all(shape.is_valid and not shape.is_empty for _, _, shape, _ in region.shapes)
    assert island.is_valid and bed.is_valid and island.contains(bed)
    assert bed.contains(shapely.Point(-601., -621.))
    for lane in ((-560., -622.), (-594., -650.), (-601., -584.), (-696., -713.)):
        assert island.distance(shapely.Point(*lane)) > 1.
    paved = shapely.union_all([p for k, _, p, _ in region.shapes if k == SHAPE["concrete"]])
    # The old striped patch is on the refuge, next to the current road.
    assert paved.contains(shapely.Point(-252., -319.))
    for a, b, half in (((-270.65, -346.63), (-292.66, -364.61), 5.25),
                       ((-245.13, -323.9), (-270.65, -346.63), 5.25),
                       ((-232.89, -338.66), (-210.63, -322.92), 6.875),
                       ((-261.13, -324.89), (-273.88, -322.88), 2.),
                       ((-716.42, -712.04), (-702.42, -713.55), 13.125)):
        assert paved.distance(shapely.LineString((a, b))) > half


def left(military=None, areas=()):
    """What is left of a pitch, a row of bays, a railway, bare soil, a goal, a pylon and two cars, all but one car in the same place."""
    at = (30., 30.)
    region = SimpleNamespace(
        name="here", areas=[(1, p, t) for p, t in areas], military=military or shapely.Polygon(),
        shapes=[(SHAPE["pitch"], 0, shapely.box(10, 10, 60, 40), ()), (SHAPE["bays"], 0, None, (*at, 0., 2.5, 5.)),
                (SHAPE["rail"], 0, shapely.LineString([(-900, 20), (900, 20)]), ()), (SHAPE["soil"], 0, shapely.box(0, 0, 90, 90), ())],
        things=[(THING[k], 0, *at, 0, 0., 0., 0., 0.) for k in ("goal", "pylon")], cars=[(*at, 0., 1), (2000., 2000., 0., 1)])
    places.keep_off(region)
    return region


def test_nothing_is_drawn_on_military_ground():
    ground = shapely.box(-50, -50, 150, 150)
    region = left(ground)
    assert [s[0] for s in region.shapes] == [SHAPE["rail"]]
    assert not ground.intersects(region.shapes[0][2]) and region.shapes[0][2].length > 1400
    assert region.things == [] and region.cars == [(2000., 2000., 0., 1)]


def test_a_new_town_being_built_has_swept_away_pitches_and_car_parks():
    town = shapely.box(-400, -400, 400, 400)
    region = left(areas=[(town, {"landuse": "construction"})])
    assert [s[0] for s in region.shapes] == [SHAPE["rail"], SHAPE["soil"]] and region.shapes[0][2].length == 1800
    assert [t[0] for t in region.things] == [THING["pylon"]] and len(region.cars) == 1


def test_the_seat_of_the_president_is_closed_like_military_ground():
    region = left(areas=[(shapely.box(-50, -50, 150, 150), {"government": "yes", "landuse": "civic_admin"})])
    assert [s[0] for s in region.shapes] == [SHAPE["rail"]] and region.closed.contains(shapely.box(-50, -50, 150, 150))


def test_no_old_house_is_named_on_a_building_site_or_round_a_palace():
    box = lambda x, side: shapely.box(x, 0, x + side, side)
    areas = [(box(0, 150), {"landuse": "construction"}), (box(2000, 150), {"historic": "castle"}), (box(4000, 150), {"amenity": "place_of_worship"}),
             (box(6000, 900), {"landuse": "construction"}), (box(8000, 150), {"landuse": "residential"}), (box(9000, 40), {"historic": "castle"}),
             (box(9500, 150), {"amenity": "place_of_worship", "building": "church"})]
    ground = places.bare(SimpleNamespace(areas=[(1, p, t) for p, t in areas]))
    assert [ground.contains(p.buffer(-1)) for p, _ in areas] == [True, True, True, False, False, False, False]


def test_elsewhere_everything_stays():
    for areas in ((), [(shapely.box(-90, -90, 90, 90), {"landuse": "construction"})], [(shapely.box(-400, -400, 400, 400), {"landuse": "residential"})]):
        region = left(areas=areas)
        assert (len(region.shapes), len(region.things), len(region.cars)) == (4, 2, 2)
