"""Dataset provenance, supervised targets and independent scoring targets for offline camera v1."""
import hashlib
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType

import numpy as np

from digital_twin.contracts.landing_camera import ContractError, Label, LABEL_VERSION, VisibleTarget, VisibilityEvent
from .camera_files import (check_depth, checksum, fields_of, file_sha256, identifier, integer, json_bytes,
                           read_array, read_json, records)
from .camera_inputs import REFERENCE_FIELDS, check_reference, open_inputs


SPLITS = ("train", "validation", "test")


@dataclass(frozen=True, slots=True)
class Episode:
    episode_id: str
    group_id: str
    source: str
    source_ref: str
    annotation_source: str


@dataclass(frozen=True, slots=True)
class Dataset:
    dataset_id: str
    dataset_version: str
    content_sha256: str
    episodes: MappingProxyType
    group_splits: MappingProxyType
    calibration_sources: MappingProxyType

    def episodes_for(self, split):
        if split not in SPLITS:
            raise ContractError("split", split)
        return tuple(e.episode_id for e in self.episodes.values() if self.group_splits[e.group_id] == split)


def _text(value, field):
    if not isinstance(value, str) or not value.strip():
        raise ContractError(field, value)
    return value


def read_dataset(directory):
    """Public provenance and group membership. Never opens pixel or target files."""
    root = Path(directory)
    doc = read_json(root / "dataset.json")
    fields_of(doc, "dataset_id dataset_version label_version content_sha256 episodes calibration_sources")
    if type(doc["label_version"]) is not int or doc["label_version"] != LABEL_VERSION:
        raise ContractError("unsupported_label_version", doc["label_version"])
    episodes = {}
    if not isinstance(doc["episodes"], list) or not doc["episodes"]:
        raise ContractError("episodes", "expected at least one episode")
    for row in doc["episodes"]:
        fields_of(row, "episode_id group_id source source_ref annotation_source", versioned=False)
        episode = Episode(**row)
        identifier(episode.episode_id, "episode_id")
        identifier(episode.group_id, "group_id")
        if episode.episode_id in episodes or episode.source not in ("fixture", "synthetic", "recorded"):
            raise ContractError("episode", episode)
        _text(episode.source_ref, "source_ref")
        _text(episode.annotation_source, "annotation_source")
        episodes[episode.episode_id] = episode
    sources = doc["calibration_sources"]
    if not isinstance(sources, dict):
        raise ContractError("calibration_sources", sources)
    for key, source in sources.items():
        identifier(key, "calibration_id")
        _text(source, "calibration_source")
    splits = read_json(root / "splits.json")
    fields_of(splits, "groups")
    fields_of(splits["groups"], " ".join(SPLITS), versioned=False)
    group_splits = {}
    for split, groups in splits["groups"].items():
        if not isinstance(groups, list):
            raise ContractError("split_group", split)
        for group in groups:
            identifier(group, "group_id")
            if group in group_splits:
                raise ContractError("split_group", f"duplicate {group}")
            group_splits[group] = split
    if set(group_splits) != {e.group_id for e in episodes.values()}:
        raise ContractError("split_group", "declared groups must cover precisely the episodes")
    return Dataset(identifier(doc["dataset_id"], "dataset_id"), identifier(doc["dataset_version"], "dataset_version"),
                   checksum(doc["content_sha256"]), MappingProxyType(episodes),
                   MappingProxyType(group_splits), MappingProxyType(sources))


def dataset_digest(root, metadata):
    """SHA-256 of sorted relative UTF-8 names + NUL + 32-byte file digests (see v1 ADR)."""
    root = Path(root)
    header = {k: v for k, v in metadata.items() if k != "content_sha256"}
    entries = {"dataset.json": hashlib.sha256(json_bytes(header)).digest(),
               "splits.json": bytes.fromhex(file_sha256(root / "splits.json"))}
    for folder in ("inputs", "targets"):
        for path in (root / folder).rglob("*"):
            if path.is_file():
                entries[path.relative_to(root).as_posix()] = bytes.fromhex(file_sha256(path))
    result = hashlib.sha256()
    for name, digest in sorted(entries.items()):
        result.update(name.encode("utf8") + b"\0" + digest)
    return result.hexdigest()


class TargetSet:
    def __init__(self, directory, inputs, episodes):
        self._directory = directory
        self._inputs = inputs
        keys = frozenset(k for k in inputs.frames if k.episode_id in episodes)
        streams = {(k.episode_id, k.camera_id) for k in keys}
        self.keys = keys
        self._rows = {}
        for row in records(directory / "frames.jsonl"):
            fields_of(row, REFERENCE_FIELDS + " labels instances z_m depth_valid")
            key = check_reference(row, inputs).key
            if key not in keys:
                raise ContractError("split_target", key)
            if key in self._rows:
                raise ContractError("duplicate_key", key)
            if (row["z_m"] is None) != (row["depth_valid"] is None):
                raise ContractError("depth", "z_m and depth_valid must be present together")
            self._rows[key] = row
        if keys != self._rows.keys():
            raise ContractError("missing_target", keys - self._rows.keys())
        actors = read_json(directory / "instances.json")
        fields_of(actors, "instances")
        self._actors = {}
        if not isinstance(actors["instances"], list):
            raise ContractError("instance", "expected instance list")
        for actor in actors["instances"]:
            fields_of(actor, "episode_id instance_id class_id", versioned=False)
            episode = identifier(actor["episode_id"], "episode_id")
            actor_key = episode, integer(actor["instance_id"], "instance_id", 1)
            label = integer(actor["class_id"], "class_id")
            if (episode not in episodes or actor_key in self._actors or actor_key[1] > 65535
                    or label not in (Label.PERSON, Label.CART)):
                raise ContractError("instance", actor_key)
            self._actors[actor_key] = label
        events = []
        self._stream_events = {}
        for row in records(directory / "events.jsonl"):
            fields_of(row, "episode_id camera_id instance_id class_id kind start_ns end_ns")
            event = VisibilityEvent(**{k: v for k, v in row.items() if k != "schema_version"})
            stream = identifier(event.episode_id, "episode_id"), identifier(event.camera_id, "camera_id")
            actor = event.episode_id, integer(event.instance_id, "instance_id", 1)
            if (stream not in streams or self._actors.get(actor) != integer(event.class_id, "class_id")
                    or event.kind not in ("visible", "occluded")
                    or integer(event.start_ns, "start_ns") >= integer(event.end_ns, "end_ns")):
                raise ContractError("visibility_event", event)
            self._stream_events.setdefault(stream, []).append(event)
            events.append(event)
        self.events = tuple(events)

    def read(self, key) -> VisibleTarget:
        if key not in self._rows:
            raise ContractError("frame_key", key)
        row = self._rows[key]
        frame = self._inputs.frames[key]

        def plane(name, dtype):
            return read_array(self._directory, row[name], frame.shape, dtype, name)

        labels, instances = plane("labels", "u1"), plane("instances", "<u2")
        if not np.isin(labels, list(Label)).all():
            raise ContractError("class_id", key)
        if not np.array_equal(instances != 0, np.isin(labels, (Label.PERSON, Label.CART))):
            raise ContractError("instance_mask", key)
        visible = set()
        for label in (Label.PERSON, Label.CART):
            for actor in np.unique(instances[labels == label]):
                if self._actors.get((key.episode_id, int(actor))) != label:
                    raise ContractError("instance_class", (key, actor))
                visible.add(int(actor))
        for event in self._stream_events.get((key.episode_id, key.camera_id), ()):
            if (event.start_ns <= frame.capture_ns < event.end_ns
                    and ((event.instance_id in visible) != (event.kind == "visible"))):
                raise ContractError("visibility_mask", (key, event))
        depth = valid = None
        if row["z_m"] is not None:
            depth, valid = plane("z_m", "<f4"), plane("depth_valid", "?")
            check_depth(depth, valid)
        return VisibleTarget(key, labels, instances, depth, valid)


def open_training_targets(directory, split, inputs):
    if split not in ("train", "validation"):
        raise ContractError("training_split", split)
    return _targets(directory, split, inputs)


def open_scoring_targets(directory, split, inputs):
    return _targets(directory, split, inputs)


def _targets(directory, split, inputs):
    dataset = read_dataset(directory)
    episodes = set(dataset.episodes_for(split))
    return TargetSet(Path(directory) / "targets" / split, inputs, episodes)


def verify_dataset(directory):
    """Full authoring/integrity audit. This explicitly opens targets in all three splits."""
    root = Path(directory)
    dataset = read_dataset(root)
    inputs = open_inputs(root / "inputs")
    if {k.episode_id for k in inputs.frames} != dataset.episodes.keys():
        raise ContractError("episodes", "frame and provenance episode IDs differ")
    if dataset.calibration_sources.keys() != inputs.calibrations.keys():
        raise ContractError("calibration_sources", "a calibration has no provenance or is missing")
    for key in inputs.frames:
        inputs.read(key)
    for split in SPLITS:
        truth = TargetSet(root / "targets" / split, inputs, set(dataset.episodes_for(split)))
        for key in truth.keys:
            truth.read(key)
    digest = dataset_digest(root, read_json(root / "dataset.json"))
    if digest != dataset.content_sha256:
        raise ContractError("dataset_checksum", root)
    return digest
