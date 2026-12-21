"""Conservative inventory for offline UAM glTF static-mesh batching.

Only the active scene is counted. Every drawn primitive is either in a
compatible group or has an explicit reason why it is left untouched.
"""
from __future__ import annotations

import copy
import hashlib
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

from build_ground_doors import matrix as node_matrix
from split_rotor_nodes import add_accessor, read_accessor, read_glb, write_glb


def _node_references(value, names):
    if isinstance(value, dict):
        for child in value.values():
            yield from _node_references(child, names)
    elif isinstance(value, list):
        for child in value:
            yield from _node_references(child, names)
    elif isinstance(value, str) and value in names:
        yield value


def _accessor_signature(document, primitive):
    signature = []
    for semantic, index in sorted(primitive["attributes"].items()):
        accessor = document["accessors"][index]
        signature.append((semantic, accessor["componentType"], accessor["type"],
                          bool(accessor.get("normalized", False))))
    return tuple(signature)


def inventory(document: dict, metadata: dict) -> dict:
    """Classify active primitive instances under their nearest motion boundary.

    An instance means a node/primitive pair: meshes referenced by two nodes
    count twice. The inventory never modifies the input document or binary.
    """
    nodes = document["nodes"]
    scenes = document["scenes"]
    roots = scenes[document.get("scene", 0)]["nodes"]
    names = {node.get("name") for node in nodes if node.get("name")}
    referenced_names = set(_node_references(metadata, names))
    animated = {channel["target"]["node"] for animation in document.get("animations", [])
                for channel in animation.get("channels", []) if "node" in channel.get("target", {})}
    joints = {joint for skin in document.get("skins", []) for joint in skin.get("joints", [])}
    boundaries = {index for index, node in enumerate(nodes)
                  if node.get("name") in referenced_names} | animated | joints
    world = {}
    nearest = {}

    def visit(index, parent, boundary):
        if index in world:
            raise ValueError(f"active scene repeats node {index}")
        world[index] = parent @ node_matrix(nodes[index])
        nearest[index] = index if index in boundaries else boundary
        for child in nodes[index].get("children", []):
            visit(child, world[index], nearest[index])

    for root in roots:
        visit(root, np.eye(4), root)

    grouped = defaultdict(list)
    excluded = []
    active_primitives = 0
    for index, node in enumerate(nodes):
        if index not in world or "mesh" not in node:
            continue
        boundary = nearest[index]
        try:
            relative = np.linalg.solve(world[boundary], world[index])
            determinant = np.linalg.det(relative[:3, :3])
        except np.linalg.LinAlgError:
            determinant = 0
        for primitive_index, primitive in enumerate(document["meshes"][node["mesh"]]["primitives"]):
            active_primitives += 1
            member = {"node": index, "primitive": primitive_index, "mesh": node["mesh"]}
            material = document.get("materials", [])[primitive.get("material", 0)] if document.get("materials") else {}
            reason = None
            if "skin" in node:
                reason = "skinned_mesh"
            elif index in animated:
                reason = "animated_node_mesh"
            elif index in joints:
                reason = "joint_node_mesh"
            elif index in boundaries:
                reason = "controlled_node_mesh"
            elif node.get("extensions"):
                reason = "node_extension"
            elif document["meshes"][node["mesh"]].get("extensions"):
                reason = "mesh_extension"
            elif document["meshes"][node["mesh"]].get("extras"):
                reason = "mesh_metadata"
            elif primitive.get("mode", 4) != 4:
                reason = "non_triangles"
            elif "indices" not in primitive:
                reason = "unindexed"
            elif "targets" in primitive:
                reason = "morph_targets"
            elif primitive.get("extensions"):
                reason = "primitive_extension"
            elif primitive.get("extras"):
                reason = "primitive_metadata"
            elif any(document["accessors"][at].get("extras") or document["accessors"][at].get("extensions")
                     for at in [*primitive["attributes"].values(), primitive["indices"]]):
                reason = "accessor_metadata"
            elif material.get("alphaMode", "OPAQUE") == "BLEND":
                reason = "blended_material"
            elif abs(determinant) <= 1e-12:
                reason = "singular_transform"
            elif determinant < 0:
                reason = "mirrored_transform"
            elif any(document["accessors"][primitive["attributes"][semantic]]["componentType"] != 5126
                     for semantic in ("POSITION", "NORMAL", "TANGENT")
                     if semantic in primitive["attributes"]):
                reason = "nonfloat_transform_attribute"
            elif any("sparse" in document["accessors"][at] or "bufferView" not in document["accessors"][at]
                     for at in [*primitive["attributes"].values(), primitive["indices"]]):
                reason = "sparse_or_implicit_accessor"
            if reason:
                excluded.append({**member, "reason": reason})
                continue
            key = (boundary, primitive.get("material"), primitive.get("mode", 4),
                   _accessor_signature(document, primitive))
            grouped[key].append(member)

    groups = []
    for key, members in grouped.items():
        boundary, material, mode, attributes = key
        if len(members) == 1:
            excluded.append({**members[0], "reason": "no_compatible_peer"})
        else:
            groups.append({"boundary": boundary, "material": material, "mode": mode,
                           "attributes": attributes, "members": members})
    groups.sort(key=lambda group: (group["boundary"], group["members"][0]["node"],
                                   group["members"][0]["primitive"]))
    excluded.sort(key=lambda item: (item["node"], item["primitive"]))
    assert sum(len(group["members"]) for group in groups) + len(excluded) == active_primitives
    return {"active_primitives": active_primitives, "boundaries": sorted(boundaries & world.keys()),
            "groups": groups, "excluded": excluded,
            "exclusion_counts": dict(Counter(item["reason"] for item in excluded))}


def _active_worlds(document):
    worlds = {}

    def visit(index, parent):
        worlds[index] = parent @ node_matrix(document["nodes"][index])
        for child in document["nodes"][index].get("children", []):
            visit(child, worlds[index])

    for root in document["scenes"][document.get("scene", 0)]["nodes"]:
        visit(root, np.eye(4))
    return worlds


def _transformed_attributes(document, binary, primitive, transform):
    """Bake a node's local vertices into its nearest motion boundary frame."""
    attributes = {name: np.asarray(read_accessor(document, binary, index))
                  for name, index in primitive["attributes"].items()}
    linear = transform[:3, :3]
    position = attributes["POSITION"].astype(float)
    attributes["POSITION"] = (np.c_[position, np.ones(len(position))] @ transform.T)[:, :3]
    if "NORMAL" in attributes:
        normals = attributes["NORMAL"] @ np.linalg.inv(linear)
        attributes["NORMAL"] = normals / np.linalg.norm(normals, axis=1)[:, None]
    if "TANGENT" in attributes:
        tangents = attributes["TANGENT"]
        vectors = tangents[:, :3] @ linear.T
        if "NORMAL" in attributes:
            normals = attributes["NORMAL"]
            vectors -= np.sum(vectors * normals, axis=1)[:, None] * normals
        vectors /= np.linalg.norm(vectors, axis=1)[:, None]
        attributes["TANGENT"] = np.c_[vectors, tangents[:, 3]]
    return attributes


def _compact(document, binary):
    """Remove dead meshes/accessors/views while retaining every scene and image."""
    unknown = set(document.get("extensionsUsed", [])) - {
        "KHR_materials_clearcoat", "KHR_materials_specular", "KHR_materials_unlit",
        "KHR_materials_ior", "KHR_materials_transmission", "KHR_texture_transform"}
    if unknown:
        raise ValueError(f"cannot compact unknown GLB extensions: {sorted(unknown)}")
    mesh_ids = sorted({node["mesh"] for node in document["nodes"] if "mesh" in node})
    mesh_map = {old: new for new, old in enumerate(mesh_ids)}
    document["meshes"] = [document["meshes"][old] for old in mesh_ids]
    for node in document["nodes"]:
        if "mesh" in node:
            node["mesh"] = mesh_map[node["mesh"]]

    used_accessors = set()
    for mesh in document["meshes"]:
        for primitive in mesh["primitives"]:
            used_accessors.update(primitive["attributes"].values())
            if "indices" in primitive:
                used_accessors.add(primitive["indices"])
            for target in primitive.get("targets", []):
                used_accessors.update(target.values())
    for animation in document.get("animations", []):
        for sampler in animation.get("samplers", []):
            used_accessors.update((sampler["input"], sampler["output"]))
    for skin in document.get("skins", []):
        if "inverseBindMatrices" in skin:
            used_accessors.add(skin["inverseBindMatrices"])
    accessor_ids = sorted(used_accessors)
    accessor_map = {old: new for new, old in enumerate(accessor_ids)}
    document["accessors"] = [document["accessors"][old] for old in accessor_ids]
    for mesh in document["meshes"]:
        for primitive in mesh["primitives"]:
            primitive["attributes"] = {name: accessor_map[old] for name, old in primitive["attributes"].items()}
            if "indices" in primitive:
                primitive["indices"] = accessor_map[primitive["indices"]]
            for target in primitive.get("targets", []):
                for name, old in target.items():
                    target[name] = accessor_map[old]
    for animation in document.get("animations", []):
        for sampler in animation.get("samplers", []):
            sampler["input"] = accessor_map[sampler["input"]]
            sampler["output"] = accessor_map[sampler["output"]]
    for skin in document.get("skins", []):
        if "inverseBindMatrices" in skin:
            skin["inverseBindMatrices"] = accessor_map[skin["inverseBindMatrices"]]

    view_ids = set()
    for accessor in document["accessors"]:
        if "bufferView" in accessor:
            view_ids.add(accessor["bufferView"])
        if "sparse" in accessor:
            view_ids.add(accessor["sparse"]["indices"]["bufferView"])
            view_ids.add(accessor["sparse"]["values"]["bufferView"])
    for image in document.get("images", []):
        if "bufferView" in image:
            view_ids.add(image["bufferView"])
    view_ids = sorted(view_ids)
    view_map = {old: new for new, old in enumerate(view_ids)}
    old_views = document["bufferViews"]
    packed = bytearray()
    new_views = []
    for old in view_ids:
        view = copy.deepcopy(old_views[old])
        if view.get("buffer", 0) != 0:
            raise ValueError("only one embedded GLB buffer is supported")
        packed.extend(b"\0" * (-len(packed) % 4))
        offset = view.get("byteOffset", 0)
        length = view["byteLength"]
        view["byteOffset"] = len(packed)
        packed.extend(binary[offset:offset + length])
        new_views.append(view)
    document["bufferViews"] = new_views
    for accessor in document["accessors"]:
        if "bufferView" in accessor:
            accessor["bufferView"] = view_map[accessor["bufferView"]]
        if "sparse" in accessor:
            accessor["sparse"]["indices"]["bufferView"] = view_map[accessor["sparse"]["indices"]["bufferView"]]
            accessor["sparse"]["values"]["bufferView"] = view_map[accessor["sparse"]["values"]["bufferView"]]
    for image in document.get("images", []):
        if "bufferView" in image:
            image["bufferView"] = view_map[image["bufferView"]]
    return packed


def batch_glb(source: Path, metadata: dict, output: Path, expected_sha256: str) -> dict:
    """Write a deterministic derivative; never replace or mutate its source."""
    source, output = Path(source), Path(output)
    if source.resolve() == output.resolve():
        raise ValueError("source and output must differ")
    raw = source.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if digest != expected_sha256:
        raise ValueError(f"source SHA mismatch: expected {expected_sha256}, actual {digest}")
    original, original_binary = read_glb(source)
    report = inventory(original, metadata)
    document = copy.deepcopy(original)
    binary = bytearray(original_binary)
    worlds = _active_worlds(original)
    moved = defaultdict(set)

    for number, group in enumerate(report["groups"]):
        names = [semantic for semantic, *_ in group["attributes"]]
        components = {semantic: component for semantic, component, *_ in group["attributes"]}
        combined = {name: [] for name in names}
        indices = []
        vertex_count = 0
        for member in group["members"]:
            node_index, primitive_index = member["node"], member["primitive"]
            primitive = original["meshes"][member["mesh"]]["primitives"][primitive_index]
            transform = np.linalg.solve(worlds[group["boundary"]], worlds[node_index])
            attributes = _transformed_attributes(original, original_binary, primitive, transform)
            count = len(attributes["POSITION"])
            for name in names:
                if len(attributes[name]) != count:
                    raise ValueError(f"attribute count mismatch: node {node_index} {name}")
                scalar = float if components[name] == 5126 else int
                combined[name].extend(tuple(scalar(value) for value in row) for row in attributes[name])
            local_indices = [int(row[0]) for row in read_accessor(original, original_binary, primitive["indices"])]
            if any(index < 0 or index >= count for index in local_indices):
                raise ValueError(f"index outside vertex range: node {node_index}")
            indices.extend((index + vertex_count,) for index in local_indices)
            vertex_count += count
            moved[node_index].add(primitive_index)
        new_attributes = {}
        for semantic, component, kind, normalized in group["attributes"]:
            if semantic in ("POSITION", "NORMAL", "TANGENT"):
                component = 5126
            index = add_accessor(document, binary, combined[semantic], kind=kind,
                                 component=component, target=34962)
            if normalized:
                document["accessors"][index]["normalized"] = True
            new_attributes[semantic] = index
        index_component = 5123 if vertex_count <= 65535 else 5125
        index_accessor = add_accessor(document, binary, indices, kind="SCALAR",
                                      component=index_component, target=34963)
        merged = {"attributes": new_attributes, "indices": index_accessor, "mode": group["mode"]}
        if group["material"] is not None:
            merged["material"] = group["material"]
        mesh_index = len(document["meshes"])
        name = f"AeroDTStaticBatch_{number:03d}"
        document["meshes"].append({"name": name, "primitives": [merged]})
        node_index = len(document["nodes"])
        document["nodes"].append({"name": name, "mesh": mesh_index})
        document["nodes"][group["boundary"]].setdefault("children", []).append(node_index)

    for node_index, primitive_indices in moved.items():
        node = document["nodes"][node_index]
        mesh = original["meshes"][node["mesh"]]
        remaining = [copy.deepcopy(primitive) for index, primitive in enumerate(mesh["primitives"])
                     if index not in primitive_indices]
        if remaining:
            replacement = copy.deepcopy(mesh)
            replacement["primitives"] = remaining
            node["mesh"] = len(document["meshes"])
            document["meshes"].append(replacement)
        else:
            node.pop("mesh")

    active_after = inventory(document, metadata)["active_primitives"]
    expected_after = report["active_primitives"] - sum(len(group["members"]) - 1 for group in report["groups"])
    if active_after != expected_after:
        raise ValueError(f"active primitive accounting failed: {active_after} != {expected_after}")
    binary = _compact(document, binary)
    # Bake after batching so the liner stays a distinct child of the cabin.
    asset_id = metadata.get("asset_id")
    if asset_id in {"kp2a", "kp2a_skid", "joby_s4", "amvlab_evtol"} and any(
            n.get("name") == "AeroDT_Cabin" for n in document["nodes"]):
        from bake_cockpit_footwell import bake
        if bake(document, binary, asset_id, metadata["cockpit"]):
            active_after += 1
    output.parent.mkdir(parents=True, exist_ok=True)
    write_glb(output, document, binary)
    return {"source_sha256": digest, "active_before": report["active_primitives"],
            "active_after": active_after, "groups": len(report["groups"]),
            "exclusion_counts": report["exclusion_counts"], "output_bytes": output.stat().st_size}
