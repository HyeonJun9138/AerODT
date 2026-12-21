"""Fit an offline same-building classifier from photographed, depth-verified wall observations."""
import argparse
from collections import Counter, defaultdict
import itertools
import json
import re

import joblib
import numpy as np
from PIL import Image
from sklearn.ensemble import ExtraTreesClassifier
from sklearn.model_selection import LeaveOneGroupOut

from intelligence.training.drone_urban.campus_capture import verify_dataset
from .__main__ import ROOT, RunLogger, write_json
from .evaluate_object_tracks import facade_projection, surface_truth, visible_building_features


def facade_appearance(face, pose, rig, atlas):
    _, cams, uv, _, visible = facade_projection(face,pose,rig)
    side = atlas.shape[0]//2
    patches = []
    for cam, (u,v) in zip(cams[visible],uv[visible]):
        x,y = int(u*side), int(v*side)
        if 2<=x<side-2 and 2<=y<side-2:
            x += cam%2*side
            y += cam//2*side
            patches.append(atlas[y-2:y+3,x-2:x+3])
    if not patches:
        return None
    rgb = np.concatenate(patches).reshape(-1,3).astype(float)/255
    intensity = rgb.mean(axis=1)
    chroma = rgb/np.maximum(.10,rgb.sum(axis=1,keepdims=True))
    quantiles = [.2,.5,.8]
    return np.concatenate([np.quantile(intensity,quantiles),np.quantile(chroma,quantiles,axis=0).ravel()])


def face_pair(first, second):
    a, b, c, d = [np.asarray(face[key])[[0, 2]] for face in (first, second) for key in ("start", "end")]
    length, span = np.linalg.norm(b - a), np.linalg.norm(d - c)
    centre_distance = np.linalg.norm((a + b - c - d) / 2)
    if min(length, span) < 1 or centre_distance > 30:
        return None
    u, v = (b - a) / length, (d - c) / span

    def projection(points, axis, extent):
        along = points @ axis
        normal = np.abs(points @ [axis[1], -axis[0]])
        overlap = max(0, min(extent, max(along)) - max(0, min(along))) / min(length, span)
        return float(np.median(normal)), overlap

    na, oa = projection(np.array([c - a, d - a]), u, length)
    nb, ob = projection(np.array([a - c, b - c]), v, span)
    bottom, other = first["start"][1], second["start"][1]
    h, k = first["height"], second["height"]
    vertical = min(bottom + h, other + k) - max(bottom, other)
    features = [int(first["track"] == second["track"]), centre_distance,
            min(np.linalg.norm(p - q) for p in (a, b) for q in (c, d)), abs(u @ v),
            min(na, nb), max(na, nb), min(oa, ob), max(oa, ob), min(length, span), max(length, span),
            abs(bottom - other), abs(h - k), vertical / max(.1, min(h, k)), int(first["source"] == second["source"]),
            sum(f["source"] == "wall_parallax" for f in (first, second))]
    if "appearance" in first and "appearance" in second:
        photos = first["appearance"], second["appearance"]
        measured = all(photo is not None for photo in photos)
        delta = np.abs(photos[0]-photos[1]) if measured else np.zeros(12)
        features.extend([int(measured),delta[:3].mean(),delta[3:].mean(),delta[3:].max()])
    return features


def observations(workspace, run, split, appearance=False):
    if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}", run):
        raise ValueError("Invalid evaluation run ID")
    folder = workspace / "logs/runs" / run
    report = json.loads((folder / "objects.json").read_bytes())
    manifest = json.loads((folder / "manifest.json").read_bytes())
    if report["split"] != split or manifest["status"] != "completed":
        raise ValueError(f"{run} must be a completed {split} evaluation")
    data = workspace / "datasets/drone_urban" / report["dataset"]
    records = json.loads((data / "frames.json").read_bytes())
    if verify_dataset(data,records) != report["sha256"]:
        raise ValueError("Evaluation and photographed dataset have different checksums")
    frames = {r["stem"]: r for r in records}
    rig = json.loads((data/"campus_capture.json").read_bytes())["calibration"]
    rows = []
    for sample in report["samples"]:
        frame = frames[sample["stem"]]
        sample["sequence"] = frame.get("sequence") or frame["stem"]
        if frame["split"] != split or not frame.get("building_labels"):
            raise ValueError("Photographed building identities are required")
        stem = data / "frames" / sample["stem"]
        if appearance:
            with Image.open(stem.with_suffix(".jpg")) as photo:
                atlas = np.asarray(photo.convert("RGB"))
            for face in sample["facade_depth"]:
                face["appearance"] = facade_appearance(face,frame["pose"],rig,atlas)
        if split != "train":
            with Image.open(stem.with_suffix(".buildings.png")) as labels:
                visible, _, _ = visible_building_features((np.asarray(labels), frame["building_features"]), surface_truth(stem.with_suffix(".png")))
            sample["visible_features"] = visible
        faces = (f for f in sample["facade_depth"] if f.get("feature"))
        for first, second in itertools.combinations(faces, 2):
            features = face_pair(first, second)
            if features is not None:
                ids = first["feature"], second["feature"]
                rows.append((features, int(ids[0] == ids[1]), frame["block"], ids))
    return rows, {"run": run, "dataset": report["dataset"], "sha256": report["sha256"], "model": report["model"]}, report["samples"]


def arrays(rows):
    if not rows:
        raise ValueError("No verified facade pairs")
    x, truth, blocks, _ = zip(*rows)
    return np.asarray(x), np.asarray(truth), np.asarray(blocks)


def grade(truth, estimate):
    return dict(pairs=len(truth), same=int(truth.sum()), correct_merge=int(((truth == 1) & estimate).sum()),
                false_merge=int(((truth == 0) & estimate).sum()), missed_merge=int(((truth == 1) & ~estimate).sum()))


def join_tracks(tracks, faces, predict, threshold):
    """Keep established tracks, and join two groups only if every cross-face pair agrees."""
    groups = [{key} for key in sorted(tracks)]
    wall_indices = defaultdict(list)
    for i, face in enumerate(faces):
        wall_indices[face["track"]].append(i)
    features, indices = [], []
    for i, j in itertools.combinations(range(len(faces)), 2):
        if faces[i]["track"] != faces[j]["track"]:
            row = face_pair(faces[i], faces[j])
            if row is not None:
                features.append(row)
                indices.append((i, j))
    scores = dict(zip(indices, predict(features))) if features else {}
    edges = {}
    for a, b in itertools.combinations(sorted(tracks), 2):
        edges[a, b] = min((scores.get(tuple(sorted((i, j))), 0.) for i in wall_indices[a] for j in wall_indices[b]), default=0.)
    for (a, b), score in sorted(edges.items(), key=lambda item: -item[1]):
        if score < threshold:
            break
        left = next(g for g in groups if a in g)
        right = next(g for g in groups if b in g)
        if left is not right and all(edges[tuple(sorted((i, j)))] >= threshold for i in left for j in right):
            left.update(right)
            groups.remove(right)
    return {key: min(group) for group in groups for key in group}


def continue_ids(assigned, previous):
    """One display ID per group, carried over by surviving camera tracks."""
    members = defaultdict(set)
    for key, group in assigned.items():
        members[group].add(key)
    votes = Counter((group,previous[key]) for key,group in assigned.items() if key in previous)
    choices = sorted(votes, key=lambda pair:(-votes[pair],pair[1] not in members[pair[0]],*pair))
    used, selected = set(), {}
    for group, identity in choices:
        if group not in selected and identity not in used:
            selected[group] = identity
            used.add(identity)
    # Groups that split can each reclaim a free member's original ID. A
    # retained alias may already use that ID elsewhere in the same frame.
    spare = min([0,*previous.values()])-1
    for group, keys in members.items():
        if group not in selected:
            free = keys-used
            identity = min(free) if free else spare
            selected[group] = identity
            used.add(identity)
            if not free:
                spare -= 1
    return {key:selected[group] for key,group in assigned.items()}


def score_frames(samples, predict, threshold):
    totals = Counter()
    previous, aliases, sequence = {}, {}, None
    for sample in samples:
        if sequence != sample["sequence"]:
            previous, aliases, sequence = {}, {}, sample["sequence"]
        truth = sample["photographed_buildings"]
        tracks = {o["id"] for o in sample["observed_objects"] if o["label"] == 5}
        faces = sample["facade_depth"]
        assigned = {key:key for key in tracks} if predict is None else join_tracks(tracks, faces, predict, threshold)
        if predict is not None:
            assigned = continue_ids(assigned,aliases)
            aliases = assigned
        identities = defaultdict(set)
        for f in faces:
            if f.get("feature"):
                identities[assigned[f["track"]]].add(f["feature"])
        eligible = sample["visible_features"]
        found = defaultdict(set)
        for track, ids in identities.items():
            if len(ids) == 1 and ids <= eligible:
                found[next(iter(ids))].add(track)
        linked = previous.keys() & found.keys()
        predicted = len(set(assigned.values()))
        totals.update(frames=1, neighbour_frames=int(truth["visible"]>1), visible=truth["visible"], predicted=predicted,
                      found=len(found), duplicates=sum(len(ids)-1 for ids in found.values()),
                      links=len(linked), id_changes=sum(previous[k].isdisjoint(found[k]) for k in linked),
                      mixed=sum(len(ids)>1 for ids in identities.values()),
                      exact_single=int(truth["visible"]==1 and len(found)==predicted==1),
                      empty_false_positives=predicted if truth["visible"]==0 else 0,
                      exact=int(truth["visible"]>1 and len(found)==truth["visible"]==predicted))
        previous = found
    return dict(totals)


def fit(workspace, folder, args):
    inputs = []
    samples = {}
    def load(run, split):
        rows, source, frames = observations(workspace, run, split, args.appearance)
        if split != "train":
            samples[run] = frames
        inputs.append(source)
        return rows

    train = [row for run in args.train for row in load(run, "train")]
    validation = {run: load(run, "val") for run in [args.val, *args.extra_val]}
    test = load(args.test, "test")
    if len({s["model"] for s in inputs}) != 1:
        raise ValueError("Optical models differ across datasets")
    reserved = {key for rows in [*validation.values(), test] for *_, ids in rows for key in ids}
    reserved.update(key for frames in samples.values() for sample in frames for key in sample["visible_features"])
    train = [row for row in train if reserved.isdisjoint(row[3])]
    if args.join_only:
        train = [row for row in train if not row[0][0]]
    x, y, groups = arrays(train)
    if len(np.unique(groups)) < 2 or len(np.unique(y)) != 2:
        raise ValueError("Need same and different buildings across at least two independent training blocks")

    def forest():
        return ExtraTreesClassifier(n_estimators=64, min_samples_leaf=4, max_depth=7, random_state=2712, n_jobs=2)

    oof = np.zeros(len(y))
    for train_idx, val_idx in LeaveOneGroupOut().split(x, y, groups):
        model = forest().fit(x[train_idx], y[train_idx])
        oof[val_idx] = model.predict_proba(x[val_idx])[:, 1] if len(model.classes_) == 2 else model.classes_[0]

    def loss(threshold):
        score = grade(y, oof >= threshold)
        return score["missed_merge"] + 3 * score["false_merge"], score["false_merge"]

    threshold = float(min(np.arange(.35, .96, .025), key=loss))
    model = forest().fit(x, y)
    joblib.dump(dict(version=2, join_only=args.join_only, appearance=args.appearance, threshold=threshold, forest=model), folder / "candidate.joblib")

    def assess(rows, run):
        features, truth, _ = arrays(rows) if rows else (np.empty((0,x.shape[1])), np.zeros(0,dtype=int), ())
        prior = features[:, 0] > 0
        def predict(values):
            return model.predict_proba(values)[:, 1]
        picked = predict(features) >= threshold if rows else np.zeros(0,dtype=bool)
        out = dict(baseline=grade(truth, prior), candidate=grade(truth, (prior | picked) if args.join_only else picked))
        if args.join_only:
            out["frames"] = dict(baseline=score_frames(samples[run], None, threshold), candidate=score_frames(samples[run], predict, threshold))
        return out

    results = {run: assess(rows, run) for run, rows in validation.items()}
    safe, gained = True, False
    for result in results.values():
        before, after = result["baseline"], result["candidate"]
        safe &= after["correct_merge"] >= before["correct_merge"] and after["false_merge"] <= before["false_merge"]
        if args.join_only:
            base, candidate = result["frames"]["baseline"], result["frames"]["candidate"]
            safe &= (candidate["found"] >= base["found"] and candidate["mixed"] <= base["mixed"]
                     and candidate["duplicates"] <= base["duplicates"] and candidate["exact"] >= base["exact"]
                     and candidate["id_changes"] <= base["id_changes"] and candidate["exact_single"] >= base["exact_single"]
                     and candidate["empty_false_positives"] <= base["empty_false_positives"])
            gained |= candidate["exact"] > base["exact"] or candidate["exact_single"] > base["exact_single"]
        else:
            gained |= after != before
    improved = bool(safe and gained)
    return dict(inputs=inputs, training_blocks=sorted(set(groups)), training_pairs=len(y),
                training_buildings=sorted({k for *_, ids in train for k in ids}), threshold=threshold,
                cross_block={"baseline": grade(y,x[:,0]>0), "candidate": grade(y,oof>=threshold)},
                join_only=args.join_only, appearance=args.appearance, validation=results[args.val], additional_validation={run:results[run] for run in args.extra_val},
                test=assess(test, args.test) if improved else None, passed_validation=improved, published=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train", nargs="+", required=True, help="Training evaluation run IDs")
    parser.add_argument("--val", required=True)
    parser.add_argument("--extra-val", nargs="*", default=[], help="Additional validation flights that must pass before testing")
    parser.add_argument("--test", required=True)
    parser.add_argument("--join-only", action="store_true", help="Learn merges between established tracks and score all predicted buildings per frame")
    parser.add_argument("--appearance", action="store_true", help="Compare brightness and chromaticity sampled from the two observed facades")
    args = parser.parse_args()
    if len(set(args.train)) != len(args.train):
        parser.error("Training runs must be unique")
    if len(set([args.val, *args.extra_val])) != 1+len(args.extra_val):
        parser.error("Validation runs must be unique")
    workspace = ROOT / "data/workspace"
    log = RunLogger(workspace, "drone_building_association", vars(args))
    try:
        write_json(log.run_dir / "evaluation.json", fit(workspace, log.run_dir, args))
        log.finish("completed")
        print(log.run_id)
    except BaseException as exc:
        log.finish("failed", str(exc))
        raise


if __name__ == "__main__":
    main()
