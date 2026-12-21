"""Checks the rig and the metre-based motion delivered to AI Labs' photographic scene."""
import base64
import io
import json
import math
import struct
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from project_support.tools.visual_assets.asset_library import read_glb

ASSETS = Path(__file__).resolve().parents[3] / "digital_twin/model_library/visual_assets/environment/urban_photography"


def test_library_field_cameras_preserve_the_full_photographs_and_oblique_control_points():
    front,side = json.loads((ASSETS / "sanghuh_cameras.json").read_bytes())
    for view in (front,side):
        with Image.open(ASSETS / view["file"]) as im:
            assert im.width == {"front": 3840, "oblique": 4096}[view["id"]]
            w,h = view["resolution"]
            assert abs(im.height - im.width*h/w) < 1
        rotation = np.array(view["world_to_camera"])
        assert np.linalg.det(rotation) == pytest.approx(1,abs=2e-7)
        assert np.allclose(rotation @ rotation.T,np.eye(3),atol=2e-7)
    points = np.array([[-34.195,33.06,.015],[34.195,33.06,.015],[-34.195,31.4,.015],[34.195,31.4,.015],
                       [-25.375,27.85,-3.8],[25.375,27.85,-3.8],[9.95,9.51,-4.32],[9.95,8.51,-4.32]])
    measured = np.array([[528.3,229.9],[1084.8,117.4],[527.2,239.9],[1089.8,130.5],
                         [592.8,262.4],[992.8,195.5],[873.2,382.2],[876.8,392.1]])
    points = (points-side["eye"]) @ np.array(side["world_to_camera"]).T
    projected = side["principal"] + side["focal"]*points[:,:2]/points[:,2:]
    assert np.sqrt(np.mean(np.sum((projected-measured)**2,axis=1))) < 1.4


def asset(name):
    raw = (ASSETS / (name + ".glb")).read_bytes()
    return read_glb(raw), memoryview(raw)[28 + struct.unpack_from("<I", raw, 12)[0]:]


@pytest.mark.parametrize("name", ["ethan", "mei", "priya"])
def test_distant_pedestrians_use_valid_reduced_triangles_on_the_same_textured_rig(name):
    parts = json.loads((ASSETS / "pedestrian_distance_indices.json").read_bytes())[name]
    doc, _ = asset("pedestrian_" + name)
    source = {n["name"]: doc["meshes"][n["mesh"]]["primitives"][0] for n in doc["nodes"] if "mesh" in n}
    assert parts.keys() == source.keys()
    detailed = distant = 0
    for mesh_name, part in parts.items():
        prim = source[mesh_name]
        assert {"POSITION", "TEXCOORD_0", "WEIGHTS_0"} <= prim["attributes"].keys()
        vertices = doc["accessors"][prim["attributes"]["POSITION"]]["count"]
        indices = np.frombuffer(base64.b64decode(part["indices"]), "<u2")
        original = doc["accessors"][prim["indices"]]["count"]
        assert part["vertices"] == vertices and indices.max() < vertices
        assert 0 < len(indices) <= original and len(indices) % 3 == 0
        detailed += original
        distant += len(indices)
    assert distant < detailed * .4


def test_registered_camera_depth_preserves_the_front_surface_and_rejects_hidden_walls_and_sky():
    for view in json.loads((ASSETS / "sanghuh_cameras.json").read_bytes()):
        with Image.open(ASSETS / ("sanghuh_" + view["id"] + "_visibility.png")) as image:
            assert list(image.size) == view["resolution"]
            surface = np.asarray(image)
        points = np.array([[-18, 22, -3.8], [0, 32, .01], [0, 21, -11], [0, 34, 4]])
        optical = (points-view["eye"]) @ np.array(view["world_to_camera"]).T
        pixels = np.floor(view["principal"] + view["focal"] * optical[:, :2] / optical[:, 2:]).astype(int)
        samples = surface[pixels[:, 1], pixels[:, 0]].astype(float)
        depth = (256 * samples[:, 0] + samples[:, 1]) / 100
        assert np.max(abs(depth[:2]-optical[:2, 2])) < .12
        assert optical[2, 2]-depth[2] > 6
        assert samples[:, 2].tolist() == [255, 255, 255, 0]


def test_engineering_windows_keep_physical_depth_and_the_road_uses_the_native_centerline():
    survey = json.loads((ASSETS / "engineering_frontages.json").read_bytes())
    site = json.loads((ASSETS.parents[4] / "data/simulation/drone/konkuk_campus.json").read_bytes())
    road = survey["road"]
    path = next(way for way in site["paths"] if way["osm"] == road["osm"])
    assert {tuple(v) for v in (road["start"], road["end"])} == set(map(tuple, path["points"][:2]))
    assert road["width_m"] == path["width_m"]
    doc, _ = asset("engineering_windows")
    assert {m["name"] for m in doc["meshes"]} == {"wide", "paired"}
    for mesh in doc["meshes"]:
        positions = [doc["accessors"][prim["attributes"]["POSITION"]] for prim in mesh["primitives"]]
        assert max(p["max"][2] for p in positions)-min(p["min"][2] for p in positions) > .20
    with Image.open(ASSETS / "gyeongwondang_asphalt.webp") as pavement:
        assert pavement.size == (1024, 1024)


def chunk(doc, data, index):
    view = doc["bufferViews"][index]
    start = view.get("byteOffset", 0)
    return data[start:start + view["byteLength"]]


def test_monument_has_a_closed_silhouette_volume_and_three_depth_registered_photographs():
    doc, data = asset("sanghuh_monument")
    body = next(n for n in doc["nodes"] if n["name"] == "Yoo Seok-chang bronze")
    rig = body["extras"]["fieldPhotographs"]
    atlas = doc["images"][doc["textures"][rig["atlas"]]["source"]]
    with Image.open(io.BytesIO(chunk(doc, data, atlas["bufferView"]))) as image:
        rgba = np.asarray(image.convert("RGBA"))
    assert [c["id"] for c in rig["cameras"]] == ["avenue", "terrace", "oblique"]
    for c in rig["cameras"]:
        x, y, w, h = np.rint(np.asarray(c["rect"])*[image.width,image.height,image.width,image.height]).astype(int)
        alpha = rgba[y:y+h,x:x+w,3]
        assert .13 < np.mean(alpha > 0) < .87 and np.unique(alpha).size > 60
        assert c["depth"][1] > c["depth"][0] > 0
        assert abs(np.linalg.det(c["rotation"])-1) < 1e-5
    points, faces, offset = [], [], 0
    for part in doc["meshes"][body["mesh"]]["primitives"]:
        pos = doc["accessors"][part["attributes"]["POSITION"]]
        index = doc["accessors"][part["indices"]]
        xyz = np.frombuffer(chunk(doc,data,pos["bufferView"]), "<f4").reshape(-1,3)
        ids = np.frombuffer(chunk(doc,data,index["bufferView"]), {5123:"<u2",5125:"<u4"}[index["componentType"]])
        points.append(xyz)
        faces.append(ids.reshape(-1,3)+offset)
        offset += len(xyz)
    xyz, welded = np.unique(np.concatenate(points), axis=0, return_inverse=True)
    triangles = welded[np.concatenate(faces)]
    edges = np.sort(np.concatenate([triangles[:,[0,1]], triangles[:,[1,2]], triangles[:,[2,0]]]),axis=1)
    assert np.all(np.unique(edges,axis=0,return_counts=True)[1] == 2)
    assert np.all(np.ptp(xyz,axis=0) > [1.7,3.8,1.7])
    roots = doc["nodes"]
    assert next(n for n in roots if n.get("extras",{}).get("courses"))["extras"]["campusLabel"] == 6
    pines = [n for n in roots if n["name"].startswith("Pruned forecourt pine")]
    assert len({tuple(n["translation"]) for n in pines}) == 4 and len({n["mesh"] for n in pines}) == 1


@pytest.mark.parametrize("name", ["ethan", "mei", "priya"])
def test_walk_has_no_artificial_ground_travel_and_pedals_use_the_same_skin(name):
    doc, data = asset("pedestrian_" + name)
    scene = doc["scenes"][doc["scene"]]
    assert 1 < scene["extras"]["walk_stride_m"] < 2
    clips = {a["name"]: a for a in doc["animations"]}
    assert set(clips) == {"walk", "pedal"}
    hips = next(i for i, n in enumerate(doc["nodes"]) if n["name"] == "mixamorig:Hips")
    walk = clips["walk"]
    root = next(c for c in walk["channels"] if c["target"] == {"node": hips, "path": "translation"})
    accessor = doc["accessors"][walk["samplers"][root["sampler"]]["output"]]
    assert accessor["componentType"] == 5126 and accessor["type"] == "VEC3"
    view = doc["bufferViews"][accessor["bufferView"]]
    offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    stride = view.get("byteStride", 12)
    samples = [struct.unpack_from("<3f", data, offset + i * stride) for i in range(accessor["count"])]
    assert math.dist(samples[0][::2], samples[-1][::2]) < .001
    assert max(s[1] for s in samples) - min(s[1] for s in samples) > .015
    targets = {doc["nodes"][c["target"]["node"]]["name"] for c in clips["pedal"]["channels"]}
    for side in ("Left", "Right"):
        assert {"mixamorig:" + side + joint for joint in ("UpLeg", "Leg", "Foot", "Arm", "ForeArm", "Hand")} <= targets
        assert {f"mixamorig:{side}Hand{finger}2" for finger in ("Index", "Middle", "Ring", "Pinky", "Thumb")} <= targets
    colors = [im for im in doc["images"] if im["name"].endswith(("_head_color", "_body_color"))]
    assert len(colors) == 2
    for color in colors:
        with Image.open(io.BytesIO(chunk(doc, data, color["bufferView"]))) as im:
            assert im.size == (2048, 2048)


def test_sparrow_has_textured_feathers_and_two_articulated_wings():
    doc, data = asset("sparrow")
    assert len(doc["skins"]) == 1 and doc["materials"][0]["alphaMode"] == "MASK"
    assert {"feather_color", "feather_normal"} == {image["name"] for image in doc["images"]}
    for image in doc["images"]:
        with Image.open(io.BytesIO(chunk(doc, data, image["bufferView"]))) as im:
            assert im.size == (1024, 1024)
    wingbeat = next(a for a in doc["animations"] if a["name"] == "wingbeat")
    targets = {doc["nodes"][c["target"]["node"]]["name"] for c in wingbeat["channels"]}
    assert {f"sparrow {side} {joint}" for side in ("L", "R") for joint in ("UpperArm", "Forearm", "Hand")} <= targets


def test_sanghuh_library_retains_photograph_resolution_window_recess_and_stair_rises():
    doc, data = asset("sanghuh_library")
    info = doc["asset"]["extras"]
    assert info["vworld_feature"] == "g52890045901000332183847500"
    assert info["source_width_px"] >= 3840
    assert info["license"] == "https://creativecommons.org/licenses/by-sa/4.0/"
    assert "Gyuwon Lee" in doc["asset"]["copyright"]
    assert (info["windows_per_storey"], info["storeys_in_bank"]) == (39, 3)

    meshes = {mesh["name"]: mesh for mesh in doc["meshes"]}

    def surface(mesh, name):
        return next(p for p in mesh["primitives"] if doc["materials"][p["material"]]["name"] == name)

    def color_texture(primitive):
        material = doc["materials"][primitive["material"]]
        return material["pbrMetallicRoughness"]["baseColorTexture"]["index"]

    def texture_pixels(primitive):
        image_index = doc["textures"][color_texture(primitive)]["source"]
        return Image.open(io.BytesIO(chunk(doc, data, doc["images"][image_index]["bufferView"])))

    def positions(primitive):
        accessor = doc["accessors"][primitive["attributes"]["POSITION"]]
        assert accessor["componentType"] == 5126 and accessor["type"] == "VEC3"
        return list(struct.iter_unpack("<3f", chunk(doc, data, accessor["bufferView"])))

    front = meshes["Photographed entrance"]
    windows = surface(front, "window bank")
    with texture_pixels(windows) as image:
        assert image.width >= 2300 and image.height >= 640
    z = [point[2] for point in positions(windows)]
    building_depth_scale = info["eave_depth_m"] / info["eave_width_m"]
    assert max(z) - min(z) == pytest.approx(.28 * building_depth_scale, abs=.001)
    for side in ("Photographed entrance", "East elevation", "North elevation", "West elevation"):
        returns = surface(meshes[side], "rainscreen return")
        assert len(positions(returns)) == 39 * 3 * 4 * 4
    rises = positions(surface(meshes["Entrance stair flights"], "stair riser"))
    elevations = sorted({round(point[1], 3) for point in rises})
    assert info["photographed_stair_edges"] == 11
    assert len(elevations) == 2 * info["photographed_stair_edges"]
    assert elevations[0] < .02 and 5.05 < elevations[-1] < 5.15
    tread = surface(meshes["Entrance stair flights"], "photographed stair tread")
    riser = surface(meshes["Entrance stair flights"], "stair riser")
    assert color_texture(tread) == color_texture(riser)
    with texture_pixels(tread) as stone:
        assert stone.width >= 3840 and stone.height >= 800
        assert list(stone.size) == info["stair_atlas_px"]
    coverage = info["stair_direct_photo_fraction"]
    assert len(coverage) == 2 * info["photographed_stair_edges"] + 1
    assert 0 < coverage[0] < .3 and any(f == 0 for f in coverage[::2])
    assert 0 < min(coverage[1::2]) and max(coverage[1::2]) <= 1
    with Image.open(ASSETS / "sanghuh_paving.webp") as photographed_paving:
        assert photographed_paving.mode == "RGBA"
        for pixels, metres in zip(photographed_paving.size, info["paving_sample_m"]):
            assert pixels == round(metres * 144)
        grain = photographed_paving.getchannel("A")
        assert len(grain.getcolors(256)) > 100
    assert "TEXCOORD_0" in surface(meshes["Sanghuh Memorial Library inscription"], "library inscription")["attributes"]


def test_library_stone_reprojects_to_the_visible_edge_in_the_oblique_field_photograph():
    doc, data = asset("sanghuh_library")
    node = next(n for n in doc["nodes"] if n.get("name") == "West landing stone sculpture")
    primitive = next(p for p in doc["meshes"][node["mesh"]]["primitives"]
                     if doc["materials"][p["material"]]["name"] == "Carved west stone")

    def accessor(index, dims):
        a = doc["accessors"][index]
        buf = chunk(doc, data, a["bufferView"])
        return np.frombuffer(buf, {5123: "<u2", 5125: "<u4", 5126: "<f4"}[a["componentType"]],
                             count=a["count"]*dims, offset=a.get("byteOffset", 0)).reshape(-1, dims)

    points = accessor(primitive["attributes"]["POSITION"], 3)
    # Canon EOS-1Ds Mark III, K148, registered to the eave, window bank and canopy.
    # The crest used to locate the stone is above these independently traced rows.
    camera = np.array([[228.48200992,273.45508182,-756.60054178,42322.94525158],
                       [-184.21902276,-410.45715387,-360.36160321,26254.49966338],
                       [-.40668790,.43376742,-.80402163,54.15560939]])
    view = points @ camera[:, :3].T + camera[:, 3]
    projected = view[:, :2] / view[:, 2:]
    triangles = projected[accessor(primitive["indices"], 1).reshape(-1, 3)]
    edges = np.concatenate([triangles[:, [i, (i+1)%3]] for i in range(3)])
    reference = [688.9,688.2,687.8,686.7,686.3,685.8,685.8,685.8,685.6,685.4,685,685,685,685]
    errors = []
    for y, observed in enumerate(reference, 402):
        a,b = edges[:,0],edges[:,1]
        crossing = (a[:,1] > y) != (b[:,1] > y)
        a,b = a[crossing],b[crossing]
        x = a[:,0] + (y-a[:,1])*(b[:,0]-a[:,0])/(b[:,1]-a[:,1])
        errors.append(abs(x.max()-observed))
    assert np.ptp(points[:,2]) > 1.5
    assert np.mean(errors) < 4
