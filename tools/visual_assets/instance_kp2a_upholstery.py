"""Build a diagnostic KP2A GLB with the seven identical seats instanced.

This writes only a trial derivative. The product catalog and source GLB are not
changed. The trial assumes that the seven seat parents keep their authored
translations; changing an individual seat's runtime transform/show would need
new instance attributes and is not supported by this derivative.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import math
from pathlib import Path

from split_rotor_nodes import add_accessor, read_glb, write_glb

EXPECTED_SHA = "746cd0624ab591e72080de0096eb2f8e904c27f24d186f31f8d4f58e83023b09"
TARGET_NAMES = ("Cabin_pilot_upholstery",) + tuple(
    f"Cabin_passenger_{index:02d}_upholstery" for index in range(1, 7))
INSTANCE_NAME = "Cabin_upholstery_instanced"
EXTENSION = "EXT_mesh_gpu_instancing"


def active_primitives(document):
    seen = set()
    count = 0
    roots = document["scenes"][document.get("scene", 0)]["nodes"]
    stack = list(roots)
    while stack:
        index = stack.pop()
        if index in seen:
            raise ValueError(f"repeated scene node {index}")
        seen.add(index)
        node = document["nodes"][index]
        if "mesh" in node:
            count += len(document["meshes"][node["mesh"]]["primitives"])
        stack.extend(node.get("children", []))
    return count


def make_instanced_doc(document, binary):
    """Return a copy containing one eight-primitive seven-instance seat node."""
    source = copy.deepcopy(document)
    output = copy.deepcopy(document)
    payload = bytearray(binary)
    nodes = output["nodes"]
    names = {node.get("name"): index for index, node in enumerate(nodes) if node.get("name")}
    if INSTANCE_NAME in names or any(
            sum(node.get("name") == name for node in nodes) != 1
            for name in ("AeroDT_Cabin", *TARGET_NAMES)):
        raise ValueError("seat hierarchy has duplicate, missing or already-instanced names")
    cabin_index = names.get("AeroDT_Cabin")
    if cabin_index is None:
        raise ValueError("AeroDT_Cabin is missing")
    cabin = nodes[cabin_index]
    if any(key in cabin for key in ("matrix", "translation", "rotation", "scale", "extensions", "skin")):
        raise ValueError("unsupported cabin transform")
    parents = {child: index for index, node in enumerate(nodes) for child in node.get("children", [])}
    moved_hierarchy = {cabin_index}
    for name in TARGET_NAMES:
        index = names[name]
        moved_hierarchy.add(index)
        if index in parents:
            moved_hierarchy.add(parents[index])
    if any(channel.get("target", {}).get("node") in moved_hierarchy
           for animation in output.get("animations", []) for channel in animation.get("channels", [])):
        raise ValueError("animated seat hierarchy is not static")

    translations = []
    shared_mesh = None
    for name in TARGET_NAMES:
        index = names.get(name)
        if index is None or index not in parents:
            raise ValueError(f"missing seat upholstery: {name}")
        node = nodes[index]
        parent_index = parents[index]
        parent = nodes[parent_index]
        translation = parent.get("translation")
        if (parent_index not in cabin.get("children", []) or
                any(key in parent for key in ("matrix", "rotation", "scale", "extensions", "skin")) or
                not isinstance(translation, list) or len(translation) != 3 or
                not all(isinstance(value, (int, float)) and math.isfinite(value) for value in translation)):
            raise ValueError(f"unsupported seat transform: {name}")
        if set(node) != {"name", "mesh"} or parent.get("children") != [index]:
            raise ValueError(f"unsupported upholstery hierarchy: {name}")
        mesh = node["mesh"]
        if shared_mesh is None:
            shared_mesh = mesh
        elif mesh != shared_mesh:
            raise ValueError("upholstery nodes do not share one mesh")
        translations.append(tuple(translation))

    mesh = output["meshes"][shared_mesh]
    if mesh.get("extensions") or any(
            primitive.get("mode", 4) != 4 or primitive.get("targets") or primitive.get("extensions") or
            output.get("materials", [])[primitive.get("material", 0)].get("alphaMode", "OPAQUE") == "BLEND"
            for primitive in mesh["primitives"]):
        raise ValueError("unsupported upholstery primitive")
    before = active_primitives(source)
    for name in TARGET_NAMES:
        nodes[names[name]].pop("mesh")
    accessor = add_accessor(output, payload, translations, kind="VEC3", component=5126)
    instance_node = {"name": INSTANCE_NAME, "mesh": shared_mesh,
                     "extensions": {EXTENSION: {"attributes": {"TRANSLATION": accessor}}}}
    cabin.setdefault("children", []).append(len(nodes))
    nodes.append(instance_node)
    for field in ("extensionsUsed", "extensionsRequired"):
        extensions = output.setdefault(field, [])
        if EXTENSION not in extensions:
            extensions.append(EXTENSION)
    after = active_primitives(output)
    expected = before - (len(TARGET_NAMES) - 1) * len(mesh["primitives"])
    if after != expected:
        raise ValueError("active primitive accounting changed unexpectedly")
    return output, payload, {"input_sha256": EXPECTED_SHA, "instances": len(TARGET_NAMES),
                             "shared_mesh": shared_mesh, "active_primitives_before": before,
                             "active_primitives_after": after, "output_extension": EXTENSION}


def build_candidate(source: Path, output: Path):
    source, output = Path(source), Path(output)
    if source.resolve() == output.resolve():
        raise ValueError("trial output must not overwrite source")
    raw = source.read_bytes()
    if hashlib.sha256(raw).hexdigest() != EXPECTED_SHA:
        raise ValueError("input changed; re-audit the active KP2A GLB before deriving")
    document, binary = read_glb(source)
    candidate, payload, report = make_instanced_doc(document, binary)
    output.parent.mkdir(parents=True, exist_ok=True)
    write_glb(output, candidate, payload)
    report["output_bytes"] = output.stat().st_size
    report["output_sha256"] = hashlib.sha256(output.read_bytes()).hexdigest()
    return report


if __name__ == "__main__":
    import json
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    print(json.dumps(build_candidate(args.source, args.output), ensure_ascii=False, indent=2))
