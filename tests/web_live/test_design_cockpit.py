"""The pilot's place in an own design: the record says what the model draws, and nothing stands before the pilot's eyes."""
import json
import math

import numpy as np
import pytest

from models.electric_components import cockpit_record
from models.electric_finishes import split_glass
from models.electric_visual import Shape
from models.packages.electric_lab.design import design, geometry, presets
from tests.web_live.test_flight_lab import dashboard  # noqa: F401
from tests.web_live.test_flight_lab import LAB, client

MANNED = {row["id"]: row["design"] for row in presets() if row["design"]["seats"]}
UNMANNED = {row["id"]: row["design"] for row in presets() if not row["design"]["seats"]}
TWO_SKINS = {"han", "mira", "kp2a", "kp2a_skid"}


def stretched(row):
    return design(dict(row, length_m=row["length_m"]*1.12, width_m=row["width_m"]*.94))


SHAPES = [pytest.param(design(d), id=key) for key, d in MANNED.items()]
SHAPES += [pytest.param(stretched(MANNED[key]), id=key+"_stretched") for key in ("kp2a", "terra")]


@pytest.fixture(scope="module")
def drawn():
    models = {}

    def draw(d):
        key = json.dumps(d, sort_keys=True)
        if key not in models:
            models[key] = Shape(d)
        return models[key]
    return draw


def faces_of(model, wanted):
    """Triangles of the body, by their paint, in the frame of the model."""
    found = [pos[faces] for node, paint, pos, _, faces, _ in model.parts
             if not model.nodes[node]["name"].startswith(("Rotor", "Tilt")) and wanted(paint)]
    return np.concatenate(found)


def hits(triangles, eye, towards):
    """Distances along a ray to the triangles it meets (Moeller and Trumbore), and which of them show their face."""
    a, ab, ac = triangles[:, 0], triangles[:, 1]-triangles[:, 0], triangles[:, 2]-triangles[:, 0]
    p = np.cross(towards, ac)
    det = np.einsum("ij,ij->i", ab, p)
    good = abs(det) > 1e-12
    inverse = np.where(good, 1/np.where(good, det, 1.), 0.)
    s = eye-a
    u = np.einsum("ij,ij->i", s, p)*inverse
    q = np.cross(s, ab)
    v = q @ towards*inverse
    t = np.einsum("ij,ij->i", ac, q)*inverse
    hit = good & (u >= 0) & (v >= 0) & (u+v <= 1) & (t > 1e-6)
    return t[hit], det[hit] > 0


def first_hit(triangles, eye, towards):
    return hits(triangles, eye, towards)[0].min(initial=math.inf)


def ray(heading_deg, up_deg):
    a, b = math.radians(heading_deg), math.radians(up_deg)
    return np.array([math.cos(b)*math.cos(a), math.sin(b), math.cos(b)*math.sin(a)])


@pytest.mark.parametrize("d", SHAPES)
def test_the_record_is_the_drawn_cockpit(drawn, d):
    record = cockpit_record(d, geometry(d))
    assert [s["id"] for s in record["screens"]] == ["pfd", "nav", "system"]
    assert (record["schema_version"], record["passenger_seats"]) == (1, d["seats"])
    assert (record["forward"], record["up"]) == ([1, 0, 0], [0, 1, 0])
    glass = faces_of(drawn(d), lambda paint: "creen" in paint).reshape(-1, 3)
    for s in record["screens"]:
        (x, y, z), w, h = s["center"], s["width"], s["height"]
        own = glass[abs(glass[:, 2]-z) < w/2+1e-3]
        low, high = own.min(axis=0), own.max(axis=0)
        assert np.allclose([low[0], low[1], high[1], low[2], high[2]], [x, y-h/2, y+h/2, z-w/2, z+w/2], atol=1e-4)
        assert w > 1.0*h        # a page of a flight display lies down
        assert (s["right"], s["up"]) == ([0, 0, 1], [0, 1, 0])


@pytest.mark.parametrize("d", SHAPES)
def test_the_pilot_sees_his_screens_and_the_horizon(drawn, d):
    record = cockpit_record(d, geometry(d))
    eye = np.array(record["eye"])
    body = faces_of(drawn(d), lambda paint: not paint.startswith("canopy"))
    for heading in (-20, 0, 20):
        for up in (-6, 0, 10):
            assert first_hit(body, eye, ray(heading, up)) > 1.5
    for s in record["screens"]:
        way = np.array(s["center"])-eye
        far = np.linalg.norm(way)
        assert first_hit(body, eye, way/far) == pytest.approx(far, abs=.02)
        assert .45 < far < 1.                                                       # within an arm's reach
    # The two small displays under them stand in the middle, as no lever is there, and lie on the panel, not in the air.
    nav, lower = record["screens"][1], record["cockpit_module"]["lower_display"]
    low = np.array(lower["center"])
    first, last = low[2]-lower["width"]/2+574/1727*lower["width"], low[2]+lower["width"]/2     # without the empty part of the weather
    assert (first+last)/2 == pytest.approx(nav["center"][2]) and low[1]+lower["height"]/2 < nav["center"][1]-nav["height"]/2
    for y, z in ((-1, -1), (-1, 1), (1, -1), (1, 1)):
        way = low+[0, y*lower["height"]/2, z*lower["width"]/2]-eye
        far = np.linalg.norm(way)
        assert far-.01 < first_hit(body, eye, way/far) < far+.11
    middle = np.array(record["screens"][1]["center"])-eye
    assert 20 < math.degrees(math.atan2(-middle[1], middle[0])) < 35
    # A head fits there: the seat's back is behind the eye, the roof above it.
    for way in ([-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]):
        assert first_hit(faces_of(drawn(d), lambda paint: True), eye, np.array(way, float)) > .1


@pytest.mark.parametrize("name", MANNED)
def test_a_pane_of_two_skins_is_clear_from_the_seat(drawn, name):
    model = drawn(design(MANNED[name]))
    parts, paints = split_glass(model)
    if name not in TWO_SKINS:
        assert parts is model.parts and paints is model.paints
        return
    def area(shape, wanted):
        return sum(np.linalg.norm(np.cross(v[f[:, 1]]-v[f[:, 0]], v[f[:, 2]]-v[f[:, 0]]), axis=1).sum()
                   for _, paint, v, _, f, _ in shape if paint == wanted)
    outer, inner = area(parts, "canopy"), area(parts, "canopy_inner")
    assert outer+inner == pytest.approx(area(model.parts, "canopy"), rel=1e-9)
    assert .8 < inner/outer < 1.25
    # Straight ahead and to both sides the pilot sees the face of the inner skin, and the outer one from behind.
    eye = np.array(cockpit_record(model.d, model.g)["eye"])
    skin = {name: np.concatenate([v[f] for _, paint, v, _, f, _ in parts if paint == name]) for name in ("canopy", "canopy_inner")}
    for heading in range(-35, 36, 7):
        for up in range(-4, 13, 4):
            tinted, clear = (hits(skin[name], eye, ray(heading, up))[1] for name in ("canopy", "canopy_inner"))
            assert not tinted.any() and clear.sum() == 1, (heading, up)
    length, = np.frombuffer(model.glb()[12:16], "<u4")
    document = json.loads(model.glb()[20:20+length])
    glass = {m["name"]: m for m in document["materials"] if m["name"].startswith("canopy")}
    assert all(m["alphaMode"] == "BLEND" for m in glass.values())
    # Two skins of .64 each let as much light through as the one that stands for both.
    assert 1-glass["canopy"]["pbrMetallicRoughness"]["baseColorFactor"][3] == pytest.approx((1-.64)**2)
    assert glass["canopy_inner"]["pbrMetallicRoughness"]["baseColorFactor"][3] < .1


@pytest.mark.parametrize("name", UNMANNED)
def test_nobody_sits_in_an_unmanned_aircraft(drawn, name):
    d = design(UNMANNED[name])
    assert cockpit_record(d, geometry(d)) is None
    assert split_glass(drawn(d))[0] is drawn(d).parts


def test_the_shelves_give_the_seat_out(dashboard):  # noqa: F811
    c = client(dashboard)
    kept = {name: c.post(LAB+"save", json=dict(design=d)).json()["id"]
            for name, d in (("manned", MANNED["kp2a"]), ("unmanned", UNMANNED["nori"]))}
    room = {row["id"]: row for row in c.get("/api/v1/drone/config").json()["models"]}
    ground = {row["id"]: row for row in c.get("/api/simulation/plans/options").json()["visual_models"]}
    record = cockpit_record(design(MANNED["kp2a"]), geometry(design(MANNED["kp2a"])))
    for shelf in (room, ground):
        assert shelf[kept["manned"]]["cockpit"] == record
        assert "cockpit" not in shelf[kept["unmanned"]]
