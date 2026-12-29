"""Check exported positions and shaft axes against the civil drone visualization contract."""
import hashlib
import json
from pathlib import Path
import struct

import pytest
from PIL import Image


LIBRARY = Path(__file__).resolve().parents[2] / "models/visual_assets/aircraft/civilian"


# "kp2a_v04:skid" is the same aircraft drawn in its skid exterior (vdt_flight.KP2A_EXTERIORS, 2026-12-03).
@pytest.mark.parametrize("identifier", ["kp2a_v04", "kp2a_v04:skid", "kp2c_v21"])
def test_vdt_surface_geometry_follows_signed_fdm_deflection(identifier):
    import numpy as np
    from models.vdt_kp2 import definition
    from tools.visual_assets import glb_scene
    from solutions.aam.flight_simulation.mission.vdt_flight import vdt_catalog

    root = Path(__file__).resolve().parents[2]
    catalog = vdt_catalog(root / "data/simulation/drone/gwangnaru_rotor.json", LIBRARY)
    identifier, _, exterior = identifier.partition(":")
    model = next(m for m in catalog["models"] if m["id"] == identifier)
    if exterior:
        model = dict(model, **next(look for look in model["exteriors"] if look["exterior"] == exterior))
        assert "kp2a_skid/" in model["model_url"]
    # The address carries the file's version as a query (`?v=<sha256 prefix>`, since 2026-11-29); the file has none.
    path = LIBRARY.joinpath(*model["model_url"].split("?")[0].split("/")[-2:])
    full = identifier == "kp2a_v04"
    meta = json.loads((path.parent / "asset.json").read_text(encoding="utf-8"))
    if not full:
        assert meta["vdt_visual"]["sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
        assert model["model_url"].endswith("?v=" + meta["vdt_visual"]["sha256"][:12])
    doc, binary = glb_scene.read_glb(path)
    names = {n["name"]: i for i, n in enumerate(doc["nodes"])}
    senses = definition(identifier).senses
    for index, (shaft, engine) in enumerate(zip(model["propellers"], (2, 0, 1, 3), strict=True)):
        assert shaft["turn"] == senses[engine]
        if index < 2:
            hinge = doc["nodes"][names[model["tilt"]["nodes"][index]]]
            assert names[shaft["node"]] in hinge["children"]
        if full:
            rig = meta["flight_visual"]["rotors"]
            part = next(p for p in rig["nodes"] if p["name"] == shaft["node"])
            assert names[part["blur_node"]] in doc["nodes"][names[shaft["node"]]]["children"]
            assert part["exposure_channel"] == index
    world = glb_scene.world_matrices(doc)
    nose, starboard = (np.array([1, 0, 0]), np.array([0, 0, 1])) if full else (
        np.array([0, 0, 1]), np.array([-1, 0, 0]))
    bearings = []
    for i, m in world.items():
        if "mesh" not in doc["nodes"][i]:
            continue
        for p in doc["meshes"][doc["nodes"][i]["mesh"]]["primitives"]:
            points = glb_scene.accessor(doc, binary, p["attributes"]["POSITION"]) @ m[:3,:3].T + m[:3,3]
            bearings.extend((min(points @ starboard), max(points @ starboard)))
    assert np.ptp(bearings) * model["visual_scale"] == pytest.approx(10 if full else 2, abs=.01)
    assert model["minimum_pixel_size"] == 0
    assert sorted(h["channel"] for h in model["control_surfaces"]) == [0, 0, 1, 2]
    for part in model["control_surfaces"]:
        i = names[part["node"]]
        matrix = world[i]
        surface = doc["meshes"][doc["nodes"][i]["mesh"]]["primitives"][0]
        points = glb_scene.accessor(doc, binary, surface["attributes"]["POSITION"]) @ matrix[:3,:3].T
        # Measure the trailing edge's vertical travel under positive deflection.
        axis = matrix[:3,:3] @ part["axis"]
        axis /= np.linalg.norm(axis)
        chord = nose - axis * (axis @ nose)
        trailing = points[np.argmin(points @ chord)]
        travel = np.cross(axis, trailing)[1] * part["sign"]
        right = (points.mean(axis=0) + matrix[:3,3]) @ starboard > 0
        if part["channel"] == 0:
            assert (travel < 0) == right
        else:
            assert right == (part["channel"] == 2)
            assert travel < 0


@pytest.mark.parametrize("family", ["multirotor", "conventional"])
def test_kp2c_panels_of_the_field_and_runway_flights_turn_trailing_edge_down(family):
    """A field or runway flight's `surface_deg` is the four panels' own angles: left aileron, right aileron,
    left ruddervator, right ruddervator, each positive with the trailing edge down."""
    import numpy as np
    from models.vdt_kp2 import definition
    from tools.visual_assets import glb_scene
    from solutions.aam.flight_simulation.mission.catalog import KP2C_PANEL_STOPS_DEG, read_catalog, read_runway_catalog

    fields = Path(__file__).resolve().parents[2] / "data/simulation/drone"
    if family == "multirotor":
        from communication.python.drone_runtime import load_profiles
        catalog = read_catalog(fields / "gwangnaru_rotor.json", load_profiles(), LIBRARY)
    else:
        from communication.python.drone_conventional_runtime import load_profiles
        catalog = read_runway_catalog(fields / "gwangnaru_runway.json", load_profiles(), LIBRARY)
    assert [m["id"] for m in catalog["models"] if "control_surfaces" in m] == ["kp2_mini"]
    # The others' panels turn by angles the page works out (panel_angles.js). The flights must not take them for their own.
    drawn = {m["id"]: m["panel_angles"] for m in catalog["models"] if "panel_angles" in m and "control_surfaces" not in m}
    assert {name: spec["source"] for name, spec in drawn.items()} == (
        {"vtol_pusher": "motion"} if family == "multirotor" else {"high_wing": "runway_loads", "powered_glider": "runway_loads"})
    for spec in drawn.values():
        assert {hinge["channel"] for hinge in spec["hinges"]} == ({0, 1, 2, 3, 4} if "wheel_radius_m" in spec else {0, 1, 2, 3})
    model = next(m for m in catalog["models"] if m["id"] == "kp2_mini")
    doc, binary = glb_scene.read_glb(LIBRARY.joinpath(*model["model_url"].split("?")[0].split("/")[-2:]))
    names = {n["name"]: i for i, n in enumerate(doc["nodes"])}
    world = glb_scene.world_matrices(doc)
    nose, port = np.array([0, 0, 1]), np.array([1, 0, 0])
    # After its own four panels the page adds the nose leg's angle and the wheels' roll.
    assert [part["channel"] for part in model["control_surfaces"]] == [0, 1, 2, 3, 4, 5, 5]
    assert model["panel_angles"] == {"source": "reported", "panels": 4, "wheel_radius_m": .0453}
    assert all(part["node"] in names for part in model["control_surfaces"])
    places = []
    for part in model["control_surfaces"][:4]:
        i = names[part["node"]]
        matrix = world[i]
        surface = doc["meshes"][doc["nodes"][i]["mesh"]]["primitives"][0]
        points = glb_scene.accessor(doc, binary, surface["attributes"]["POSITION"]) @ matrix[:3,:3].T
        axis = matrix[:3,:3] @ part["axis"]
        axis /= np.linalg.norm(axis)
        chord = nose - axis * (axis @ nose)
        trailing = points[np.argmin(points @ chord)]
        assert np.cross(axis, trailing)[1] * part["sign"] < 0
        centre = points.mean(axis=0) + matrix[:3,3]
        places.append((centre @ port > 0, centre @ nose))
    assert [left for left, _ in places] == [True, False, True, False]
    # The ailerons are on the wing, the ruddervators behind them on the tail.
    assert min(places[0][1], places[1][1]) > max(places[2][1], places[3][1]) + .5
    aileron, left, right = definition("kp2c_v21").surface_limits_deg
    assert KP2C_PANEL_STOPS_DEG == (aileron, aileron, left, right)


@pytest.mark.parametrize("name", ["compact", "camera", "utility", "hex_pro", "vtol_pusher",
                                  "kp2_mini", "high_wing", "powered_glider"])
def test_swept_disc_stays_on_the_authored_propeller_shaft(name):
    import numpy as np
    from tools.visual_assets import glb_scene

    folder = LIBRARY / ("drone_" + name)
    doc, blob = glb_scene.read_glb(folder / "model.glb")
    metadata = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    nodes = {node["name"]: node for node in doc["nodes"]}
    for index, rotor in enumerate(metadata["moving_parts"]["propellers"]):
        shaft = rotor["axis"].index(1)
        plane = [(shaft + 1) % 3, (shaft + 2) % 3]
        primitives = doc["meshes"][nodes[rotor["node"]]["mesh"]]["primitives"]
        sweep = [p for p in primitives if doc["materials"][p["material"]]["name"] == "Propeller sweep"]
        assert len(sweep) == 1
        sweep = sweep[0]
        material = doc["materials"][sweep["material"]]
        assert material["alphaMode"] == "BLEND" and material["doubleSided"]
        assert material["pbrMetallicRoughness"]["baseColorFactor"][3] == 0
        blades = [p for p in primitives if doc["materials"][p["material"]]["name"] in {"Propeller", "Blade tip"}]
        assert blades
        blade_positions = np.concatenate([glb_scene.accessor(doc, blob, p["attributes"]["POSITION"]) for p in blades])
        sweep_positions = glb_scene.accessor(doc, blob, sweep["attributes"]["POSITION"])
        assert np.ptp(sweep_positions[:, shaft]) < 1e-6
        assert blade_positions[:, shaft].min() <= sweep_positions[0, shaft] <= blade_positions[:, shaft].max()
        assert np.linalg.norm(sweep_positions[:, plane], axis=1).max() == pytest.approx(
            np.linalg.norm(blade_positions[:, plane], axis=1).max(), rel=.01)
        tag_midpoint = 4 + 8 * index + (64 if name == "kp2_mini" else 0)
        for p in blades:
            assert doc["materials"][p["material"]]["alphaMode"] == "BLEND"
            tag = glb_scene.accessor(doc, blob, p["attributes"]["TEXCOORD_1"])
            assert (tag == [tag_midpoint, -2]).all()
        sweep_tag = glb_scene.accessor(doc, blob, sweep["attributes"]["TEXCOORD_1"])
        assert abs(sweep_tag[:, 0] - tag_midpoint).max() == pytest.approx(1)
        assert abs(sweep_tag[:, 1]).max() == pytest.approx(1)


@pytest.mark.parametrize("name,codes,axes,turns,ground,gimbal", [
    ("hex_pro", ["ROTOR_" + str(i) for i in range(1, 7)], "yyyyyy", [-1, 1, -1, 1, -1, 1], .28, True),
    ("vtol_pusher", ["ROTOR_FL", "ROTOR_FR", "ROTOR_RL", "ROTOR_RR", "PUSHER"], "yyyyz",
     [-1, 1, 1, -1, 1], .22, True),
    ("kp2_mini", ["ROTOR_FL", "ROTOR_FR", "ROTOR_RL", "ROTOR_RR"], "zzyy", [-1, 1, 1, -1], .17, False),
    ("high_wing", ["PROP_1"], "z", [1], .13, False),
    ("powered_glider", ["PROP_1"], "z", [1], .12, False),
])
def test_exported_airframe_axes_and_contact_plane(name, codes, axes, turns, ground, gimbal):
    folder = LIBRARY / ("drone_" + name)
    metadata = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    raw = (folder / "model.glb").read_bytes()
    gltf = json.loads(raw[20:20 + struct.unpack_from("<I", raw, 12)[0]])
    nodes = {n["name"]: n for n in gltf["nodes"]}
    controls = metadata["moving_parts"]["propellers"]
    assert [p["node"] for p in controls] == ["DRONE_" + code for code in codes]
    assert metadata["display"]["ground_clearance_m"] == ground
    assert [p["turn"] for p in controls] == turns
    assert [p["turn"] for p in metadata["rotors"]["nodes"]] == turns

    def bounds(node):
        primitives = gltf["meshes"][node["mesh"]]["primitives"]
        return [gltf["accessors"][p["attributes"]["POSITION"]] for p in primitives]

    # The rigs store static landing gear in Airframe geometry. The trainer's wheels turn, on nodes of their own.
    # The KP-2C's turn on the model it is flown as (test_kp2_exterior_remodel.py), not on this blueprint miniature.
    legs = [] if name == "kp2_mini" else metadata["moving_parts"].get("landing_gear", {}).get("legs", [])
    wheels = [nodes[leg["wheels"][0]["node"]] for leg in legs]
    below = {child: node.get("translation", [0, 0, 0])[1] for node in gltf["nodes"] for child in node.get("children", [])}
    floor = min(a["min"][1] + node.get("translation", [0, 0, 0])[1] + (below[gltf["nodes"].index(node)] if node in wheels else 0)
                for node in (nodes["Airframe"], *wheels) for a in bounds(node))
    assert floor == pytest.approx(-ground, abs=.001)
    for control, axis in zip(controls, axes, strict=True):
        node = nodes[control["node"]]
        shaft = "xyz".index(axis)
        assert control["axis"] == [int(i == shaft) for i in range(3)]
        assert "rotation" not in node
        positions = bounds(node)
        size = [max(a["max"][i] for a in positions) - min(a["min"][i] for a in positions)
                for i in range(3)]
        assert size[shaft] < .3 * max(size)

    assert ("DRONE_GIMBAL" in nodes) == gimbal
    assert metadata["validation"]["browser_sha256"] == hashlib.sha256(raw).hexdigest()
    assert metadata["validation"]["gltf_errors"] == 0
    with Image.open(folder / "preview.webp") as image:
        assert image.mode == "RGBA" and min(image.size) > 90
    with Image.open(folder / "thumbnail.jpg") as image:
        assert image.size == (480, 340)


def test_vdt_kp2c_draws_the_packaged_two_blades_and_diameter_on_every_shaft():
    import numpy as np
    from models.vdt_kp2 import definition
    from tools.visual_assets import glb_scene

    folder = LIBRARY / "drone_kp2_mini"
    asset = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    model = definition("kp2c_v21")
    doc, blob = glb_scene.read_glb(folder / asset["vdt_visual"]["path"])
    nodes = {node["name"]: node for node in doc["nodes"]}
    scale = model.span / asset["display"]["wing_span_m"]
    for index, rotor in enumerate(asset["moving_parts"]["propellers"]):
        shaft = rotor["axis"].index(1)
        plane = [(shaft + 1) % 3, (shaft + 2) % 3]
        parts = doc["meshes"][nodes[rotor["node"]]["mesh"]]["primitives"]
        blades = [p for p in parts if doc["materials"][p["material"]]["name"] in ("Propeller", "Blade tip")]
        xyz = np.concatenate([glb_scene.accessor(doc, blob, p["attributes"]["POSITION"]) for p in blades])
        r = np.linalg.norm(xyz[:, plane], axis=1)
        tips = xyz[r > .94 * r.max()]
        angles = np.sort(np.arctan2(tips[:, plane[1]], tips[:, plane[0]]))
        gaps = np.diff(angles, append=angles[0] + 2 * np.pi)
        assert np.sum(gaps > .3) == model.blades
        assert 2 * r.max() * scale == pytest.approx(model.diameter, abs=1e-5)
        sweep = next(p for p in parts if doc["materials"][p["material"]]["name"] == "Propeller sweep")
        disc = glb_scene.accessor(doc, blob, sweep["attributes"]["POSITION"])
        assert 2 * np.linalg.norm(disc[:, plane], axis=1).max() * scale == pytest.approx(model.diameter, abs=1e-5)
        assert np.ptp(disc[:, shaft]) < 1e-6 and tips[:, shaft].min() <= disc[0, shaft] <= tips[:, shaft].max()
        tag = glb_scene.accessor(doc, blob, sweep["attributes"]["TEXCOORD_1"])
        assert tag[0] == pytest.approx([4 + 8 * index, 0])  # two-blade shader slot for this shaft


def test_kp2_mini_has_original_white_exterior_and_two_front_hinges():
    from tools.visual_assets import glb_scene
    import numpy as np

    folder = LIBRARY / "drone_kp2_mini"
    source_path = LIBRARY / "kp2a/model.glb"
    meta = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    assert meta["source"]["sha256"] == hashlib.sha256(source_path.read_bytes()).hexdigest()
    model, blob = glb_scene.read_glb(folder / "model.glb")
    source, src_blob = glb_scene.read_glb(source_path)
    by_name = {node["name"]: i for i, node in enumerate(model["nodes"])}
    world = glb_scene.world_matrices(model)
    assert meta["moving_parts"]["tilt"] == {"axis": [-1, 0, 0], "nodes": ["DRONE_TILT_FL", "DRONE_TILT_FR"]}
    for suffix, side in (("FL", 1), ("FR", -1)):
        hinge = by_name["DRONE_TILT_" + suffix]
        rotor = by_name["DRONE_ROTOR_" + suffix]
        assert rotor in model["nodes"][hinge]["children"]
        assert world[hinge][:3, 3] == pytest.approx([side*.53058, .37975, .52223], abs=.0001)
        assert world[rotor][:3, 3] == pytest.approx([side*.53058, .36110, .59108], abs=.0001)
    for suffix, side in (("RL", 1), ("RR", -1)):
        rotor = by_name["DRONE_ROTOR_" + suffix]
        assert rotor in model["nodes"][0]["children"]
        assert world[rotor][:3, 3] == pytest.approx([side*.53058, .40246, -.59108], abs=.0001)

    # Sample the original windshield against the miniature's opaque white skin.
    white = next(i for i, m in enumerate(model["materials"]) if m["name"] == "Opaque white fuselage")
    assert model["materials"][white].get("alphaMode", "OPAQUE") == "OPAQUE"
    colour = model["materials"][white]["pbrMetallicRoughness"]["baseColorFactor"]
    assert min(colour[:3]) > .8 and colour[3] == 1
    airframe = model["meshes"][model["nodes"][by_name["Airframe"]]["mesh"]]
    skin = next(p for p in airframe["primitives"] if p["material"] == white)
    mini_xyz = glb_scene.accessor(model, blob, skin["attributes"]["POSITION"])
    assert meta["display"]["extent"]["width_x"] == pytest.approx(2.4)
    window = next(n for n in source["nodes"] if n["name"].endswith("_KP2A_BodyWindow"))
    scale = 2.4 / 10.17715502
    for p in source["meshes"][window["mesh"]]["primitives"]:
        xyz = glb_scene.accessor(source, src_blob, p["attributes"]["POSITION"])
        converted = xyz[:, [2, 1, 0]] * [-scale, scale, scale] + [0, .357320807, .50325 * scale]
        assert np.max(np.min(np.linalg.norm(converted[::31, None, :] - mini_xyz[None], axis=2), axis=1)) < 1e-5


def _vdt_kp2c():
    from tools.visual_assets import glb_scene

    folder = LIBRARY / "drone_kp2_mini"
    asset = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    doc, blob = glb_scene.read_glb(folder / asset["vdt_visual"]["path"])
    return asset, doc, blob


def _mesh_points(doc, blob, node, materials=None):
    import numpy as np
    from tools.visual_assets import glb_scene

    parts = [glb_scene.accessor(doc, blob, p["attributes"]["POSITION"])
             for p in doc["meshes"][node["mesh"]]["primitives"]
             if materials is None or doc["materials"][p["material"]]["name"] in materials]
    return np.concatenate(parts) if parts else np.empty((0, 3))


def test_vdt_kp2c_is_drawn_as_the_built_test_vehicle():
    """The KP-2C as photographed on the pad (2026-12-04): carbon booms, bare motors, wooden two-blade
    propellers, an all-white airframe and a direct-drive servo on each front tilt hinge."""
    import numpy as np
    from tools.visual_assets import glb_scene

    asset, doc, blob = _vdt_kp2c()
    names = {node["name"]: node for node in doc["nodes"]}
    material = {m["name"]: m for m in doc["materials"]}
    assert "Accent" not in material  # no blue tips
    weave = material["Carbon boom"]["pbrMetallicRoughness"]
    assert "baseColorTexture" in weave and max(weave["baseColorFactor"][:3]) < .2
    for name in ("Propeller", "Blade tip", "Propeller sweep"):
        r, g, b, _ = material[name]["pbrMetallicRoughness"]["baseColorFactor"]
        assert r > g > b and r > 2.5 * b, name  # wood
    assert (folder := LIBRARY / "drone_kp2_mini" / asset["vdt_visual"]["preview"]["path"]).exists()
    assert asset["vdt_visual"]["preview"]["sha256"] == hashlib.sha256(folder.read_bytes()).hexdigest()

    # Hinges and shafts stay where the miniature has them; the rotors hang from their hinges.
    mini, _ = glb_scene.read_glb(LIBRARY / "drone_kp2_mini/model.glb")
    mini_world, world = glb_scene.world_matrices(mini), glb_scene.world_matrices(doc)
    index = {node["name"]: i for i, node in enumerate(doc["nodes"])}
    mini_index = {node["name"]: i for i, node in enumerate(mini["nodes"])}
    for name in ("DRONE_TILT_FL", "DRONE_TILT_FR", "DRONE_ROTOR_FL", "DRONE_ROTOR_FR", "DRONE_ROTOR_RL", "DRONE_ROTOR_RR"):
        assert world[index[name]][:3, 3] == pytest.approx(mini_world[mini_index[name]][:3, 3], abs=1e-6)
    airframe = names["Airframe"]
    for side, sign in (("FL", 1), ("FR", -1)):
        hinge, rotor = names["DRONE_TILT_" + side], names["DRONE_ROTOR_" + side]
        assert index["DRONE_ROTOR_" + side] in hinge["children"]
        at = np.asarray(hinge["translation"])
        # The servo body is fixed to the airframe, inboard of the hinge, its output on the hinge line.
        servo = _mesh_points(doc, blob, airframe, {"Servo case", "Servo heat sink"})
        servo = servo[np.linalg.norm(servo[:, 1:] - at[1:], axis=1) < .05]
        servo = servo[np.sign(servo[:, 0]) == sign]
        assert len(servo) and np.all(sign * (servo[:, 0] - at[0]) < -.025)
        # Its horn turns with the bracket, centred on the hinge axis (the node's X axis).
        horn = _mesh_points(doc, blob, hinge, {"Servo horn"})
        assert len(horn) and np.abs(horn[:, 1:].mean(axis=0)).max() < 1e-3
        # Through the whole tilt the bracket and the motor never reach into the servo or the fork cheeks.
        moving = np.vstack([_mesh_points(doc, blob, hinge, {"Black anodised"}),
                            _mesh_points(doc, blob, rotor, {"Motor bell", "Motor cap", "Prop hub"})
                            + np.asarray(rotor["translation"])])
        lo, hi = servo.min(axis=0) - at + .001, servo.max(axis=0) - at - .001
        for degrees in range(0, 91, 5):
            a = np.radians(degrees)
            # The flight view turns the hinge about -X by the tilt from cruise.
            turn = np.array(((1, 0, 0), (0, np.cos(a), np.sin(a)), (0, -np.sin(a), np.cos(a))))
            inside = np.all((moving @ turn.T > lo) & (moving @ turn.T < hi), axis=1)
            assert not inside.any(), (side, degrees)
    # The bells and propeller hubs turn with their shafts; the motor bases stay put.
    for code in ("FL", "FR", "RL", "RR"):
        rotor_materials = {doc["materials"][p["material"]]["name"]
                           for p in doc["meshes"][names["DRONE_ROTOR_" + code]["mesh"]]["primitives"]}
        assert {"Motor bell", "Prop hub", "Propeller", "Propeller sweep"} <= rotor_materials
        assert "Graphite composite" not in rotor_materials  # the KP-2A spinner and fairing hub are gone
    booms = _mesh_points(doc, blob, airframe, {"Carbon boom"})
    for sign in (1, -1):
        side = booms[np.sign(booms[:, 0]) == sign]
        rear = world[index["DRONE_ROTOR_R" + ("L" if sign > 0 else "R")]][:3, 3]
        assert side[:, 2].min() < rear[2] - .03 and side[:, 2].max() > .45

@pytest.mark.parametrize('asset_id', ['kp2a', 'kp2a_skid'])
def test_kp2a_fleet_variant_is_bound_to_the_published_exterior(asset_id):
    from models.visual_catalog import read_visual_catalog
    directory = LIBRARY / asset_id
    rig = json.loads((directory/'asset.json').read_text(encoding='utf-8'))['flight_visual']
    binary = (directory/rig['compact_path']).read_bytes()
    assert hashlib.sha256(binary).hexdigest() == rig['compact_sha256']
    assert len(binary) == rig['compact_bytes'] < rig['distant_bytes'] / 4
    assert rig['compact_source_sha256'] == rig['distant_sha256']
    catalog = read_visual_catalog(LIBRARY.parents[1])
    record = next(r for r in catalog['assets'] if r['asset_id']==asset_id)
    assert record['flight_visual']['compact_uri'].endswith(f'/{asset_id}/'+rig['compact_path'])
    assert record['flight_visual']['distant_uri'].endswith(f'/{asset_id}/'+rig['distant_path'])
    assert record['flight_visual']['size_m'] == rig['display_extent_m']



def test_kp2c_practice_runway_and_vdt_share_two_wooden_blades_not_dynamics():
    from engine.dynamics import resolve_flight
    from solutions.aam.flight_simulation.mission.catalog import _aircraft, OPERATING_PROFILES, CONVENTIONAL_PROFILES
    from solutions.aam.flight_simulation.mission.vdt_flight import vdt_catalog

    root = Path(__file__).resolve().parents[2]
    config = vdt_catalog(root / "data/simulation/drone/gwangnaru_rotor.json", LIBRARY)
    a, c = (next(m for m in config["models"] if m["id"] == key) for key in ("kp2a_v04", "kp2c_v21"))
    assert [look["name"] for look in a["exteriors"]] == ["KP2A", "KP2A-SKID"]
    assert c["name"] == "KP2C"
    assert "/vdt_model.glb?v=" in c["model_url"] and "/vdt_preview.webp" in c["preview_url"]
    for family, profiles in (("multirotor", OPERATING_PROFILES), ("conventional", CONVENTIONAL_PROFILES)):
        key = "kp2_mini"
        dynamics = resolve_flight(family, key)
        row = _aircraft(LIBRARY, key, profiles[key], {"mass_kg": dynamics.mass_kg, "body_clearance_m": .17}, family)
        assert row["id"] == key and row["dynamics"] == dynamics.reference()
        for field in ("name", "name_en", "model_url", "preview_url", "propellers", "tilt", "rotor_blades"):
            assert row[field] == c[field], field
