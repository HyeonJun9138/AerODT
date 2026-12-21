"""Calibrate visible road-user position and extent from independent fisheye detections."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image
from sklearn.ensemble import ExtraTreesRegressor
from sklearn.model_selection import LeaveOneGroupOut

from intelligence.training.drone_urban.campus_capture import CLASSES, level_vectors, rays, unpack_truth, verify_dataset
from user_application.apps.web_dashboard.domains.camera_instances import MODEL_SHA256
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
from .__main__ import ROOT, RunLogger, lock, write_json


def reference_surfaces(path, rig, directions, pose, requested):
    with Image.open(path) as image:
        depth, labels, ids = unpack_truth(np.asarray(image.convert("RGB")))
    side = depth.shape[0] // 2
    points, boxes = {}, {}
    for cam, mount in enumerate(rig["mounts"]):
        y, x = divmod(cam, 2)
        tile = np.s_[y*side:(y+1)*side, x*side:(x+1)*side]
        selected = np.isin(labels[tile], requested) & (ids[tile] > 0) & (depth[tile] > 0) & (depth[tile] < 4094)
        for key in np.unique(ids[tile][selected]):
            py, px = np.nonzero(selected & (ids[tile] == key))
            label = int(labels[tile][py[0], px[0]])
            radial = np.expm1(depth[tile][py, px].astype(float)*np.log(129)/4094)
            frd = directions[cam][py, px]*radial[:, None] + mount["offset_frd_m"]
            ned = level_vectors(frd, pose["pitch_deg"], pose["roll_deg"])
            geom = np.stack((ned[:, 1], -ned[:, 2], -ned[:, 0]), axis=1)
            points.setdefault(int(key), []).append(geom)
            boxes.setdefault((cam, label), []).append((int(key), [px.min(), py.min(), px.max()+1, py.max()+1]))
    return {key: np.concatenate(parts) for key, parts in points.items()}, boxes


def overlap(a, b):
    area = max(0, min(a[2], b[2])-max(a[0], b[0]))*max(0, min(a[3], b[3])-max(a[1], b[1]))
    return area / max(1, (a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-area)


def extract(lab, folder, split, log, labels=None, person_proposals=False,person_candidate=None):
    records = json.loads((folder/"frames.json").read_bytes())
    definition = json.loads((folder/"campus_capture.json").read_bytes())
    checksum = verify_dataset(folder, records)
    rows = [r for r in records if r["split"] == split and
            (split != "val" or int(r["block"].split("_")[1]) < 3)]
    if not rows:
        raise ValueError("No optical exposures in the selected split")
    active = lab.read("campus_active.json")
    supplement = lab.proposal_model("person",active["run_id"],person_candidate) if person_proposals or person_candidate else None
    if (person_proposals or person_candidate) and not supplement:
        raise ValueError("A registered pedestrian outline classifier is required")
    if active["calibration"] != definition["calibration"] or active["size"] != definition["size"]:
        raise ValueError("Camera calibration or source resolution differs")
    side = active["size"]
    directions = rays(side)
    samples = []
    with TemporaryDirectory(dir=log.run_dir) as tmp, subprocess.Popen(
        ["node", str(ROOT/"intelligence/training/drone_urban/replay_object_tracks.mjs")],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf8"
    ) as worker:
        raw = Path(tmp)/"optical.rgba"
        try:
            for i, row in enumerate(rows):
                stem = folder/"frames"/row["stem"]
                jpg = stem.with_suffix(".jpg").read_bytes()
                if supplement:
                    detector=lab.individual_detector()
                    if not detector:raise FileNotFoundError("Missing individual detector")
                    _,crop=detector.detect_with_proposals(jpg,None,supplement)
                else:
                    crop = lab.instance_boxes(jpg)
                if crop is None:
                    raise FileNotFoundError("Install the individual detector before calibration")
                if labels:
                    crop = [box for box in crop if box[1] in labels]
                if crop:
                    pose = row["pose"]
                    h = pose["altitude_m"]
                    optical, _ = lab.campus_mask(jpg, (h, pose["pitch_deg"], pose["roll_deg"]), active, rgba=True)
                    raw.write_bytes(optical)
                    request = dict(operation="road_user_features", group=folder.name, side=side, rig=active["calibration"],
                                   pose={**pose, "height_m": h}, instances=crop, packed=str(raw))
                    worker.stdin.write(json.dumps(request)+"\n")
                    worker.stdin.flush()
                    observations = json.loads(worker.stdout.readline())
                    # Ground truth is opened after the receiver has emitted its optical observations.
                    points, boxes = reference_surfaces(stem.with_suffix(".png"), active["calibration"], directions,
                                                       pose, [c[1] for c in crop])
                    for obs in observations:
                        ray, origin = np.asarray(obs["ray"]), np.asarray(obs["origin"])
                        candidates = boxes.get((obs["cam"], obs["label"]), [])
                        iou, key = max(((overlap(obs["box"], box), k) for k, box in candidates), default=(0, 0))
                        target = None
                        if iou >= .30 and len(points[key]) >= 12:
                            coords = points[key]
                            lo, hi = np.percentile(coords, [2, 98], axis=0)
                            center = (lo+hi)/2
                            horizontal = np.linalg.norm(ray[[0, 2]])
                            radial = np.linalg.norm((center-origin)[[0, 2]])/horizontal
                            across = (coords[:, 0]*ray[2]-coords[:, 2]*ray[0])/horizontal
                            breadth = float(np.diff(np.percentile(across, [2, 98]))[0])
                            if 1 <= radial <= 28 and breadth > .04 and hi[1]-lo[1] > .10:
                                target = [float(radial), float(center[1]+h), float(hi[1]-lo[1]), breadth, *center.tolist()]
                        samples.append(dict(x=obs["features"], label=obs["label"], base=obs["base"], ray=obs["ray"],
                                            origin=obs["origin"], height=h, target=target))
                if (i+1) % 100 == 0:
                    log.log("observations", split, data={"completed": i+1, "exposures": len(rows)})
        finally:
            worker.stdin.close()
        if worker.wait():
            raise RuntimeError("Optical extractor failed")
    header = dict(dataset=folder.name, checksum=checksum, source_sha256=active["sha256"], detector=MODEL_SHA256,
                  split=split, blocks=sorted({r["block"] for r in rows}), exposures=len(rows), observations=len(samples),
                  selected_labels=sorted(labels) if labels else None,
                  person_proposal_model=supplement["run_id"] if supplement else None)
    (log.run_dir/"optical_samples.json").write_text(json.dumps(samples, separators=(",", ":")), "utf8")
    write_json(log.run_dir/"evaluation.json", header)
    return header


def encode(forest):
    trees = []
    for estimator in forest.estimators_:
        t = estimator.tree_
        nodes = []
        for n, feature in enumerate(t.feature):
            if feature < 0:
                nodes.append([-1, *np.round(t.value[n].reshape(-1), 7).tolist()])
            else:
                nodes.append([int(feature), float(t.threshold[n]), int(t.children_left[n]), int(t.children_right[n])])
        trees.append(nodes)
    return trees


def bus_axes(rows):
    rays = np.asarray([r["ray"] for r in rows])
    horizontal = np.linalg.norm(rays[:, [0, 2]], axis=1)
    forward = rays[:, [0, 2]] / horizontal[:, None]
    return horizontal, forward, np.column_stack((forward[:, 1], -forward[:, 0]))


def bus_geometry(rows, params):
    positive = [r for r in rows if r["target"]]
    truth = np.asarray([r["target"] for r in positive])
    horizontal, forward, lateral = bus_axes(positive)
    origins = np.asarray([r["origin"] for r in positive])
    delta = truth[:, [4, 6]] - origins[:, [0, 2]]
    distance = np.maximum(.01, np.sum(delta * forward, axis=1) / horizontal)
    log_ratio = np.log(distance / [r["base"] for r in positive])
    values = np.column_stack((log_ratio, truth[:, 1:4], np.sum(delta * lateral, axis=1)))
    return ExtraTreesRegressor(**params).fit([r["x"] for r in positive], values)


def geometry_errors(rows, geometry):
    prediction = geometry.predict([r["x"] for r in rows])
    truth = np.asarray([r["target"] or [0.] * 7 for r in rows])
    distance = np.asarray([r["base"] for r in rows]) * np.exp(prediction[:, 0])
    position = np.asarray([r["origin"] for r in rows]) + distance[:, None] * np.asarray([r["ray"] for r in rows])
    position[:, 1] = prediction[:, 1] - [r["height"] for r in rows]
    if prediction.shape[1] == 5:
        position[:, [0, 2]] += prediction[:, 4, None] * bus_axes(rows)[2]
    return distance, np.linalg.norm(position - truth[:, 4:], axis=1), truth[:, 0]


def fit_class(training, validation, label, metric_bus=False):
    tr = [r for r in training if r["label"] == label]
    va = [r for r in validation if r["label"] == label]
    pos = [r for r in tr if r["target"]]
    if len({len(r["x"]) for r in [*tr, *va]}) > 1:
        raise ValueError("Optical feature dimensions differ between captures. Re-extract the affected class.")
    if len(pos) < 32 or len(va) < 12:
        return None, dict(training=len(tr), positive_training=len(pos), validation=len(va))
    params = dict(n_estimators=24, max_depth=8, min_samples_leaf=3, n_jobs=2, random_state=51429)
    if metric_bus:
        params["n_estimators"] = 48
        groups = [r["capture"] for r in tr]
        quality_targets = np.zeros(len(tr))
        if len(set(groups)) < 2:
            raise ValueError("Bus centre confidence needs independent training captures")
        for train, held in LeaveOneGroupOut().split(tr, groups=groups):
            kept = [tr[i] for i in train]
            if sum(bool(r["target"]) for r in kept) < 20:
                raise ValueError("Insufficient positive bus crops for cross-validation")
            _, error, radial = geometry_errors([tr[i] for i in held], bus_geometry(kept, params))
            quality_targets[held] = (error <= 2) & (radial >= 2) & (radial <= 20)
        geometry = bus_geometry(tr, params)
    else:
        quality_targets = [int(r["target"] is not None) for r in tr]
        values = np.asarray([r["target"][:4] for r in pos])
        values[:, 0] = np.log(values[:, 0]/np.asarray([r["base"] for r in pos]))
        geometry = ExtraTreesRegressor(**params).fit([r["x"] for r in pos], values)
    quality = ExtraTreesRegressor(**params).fit([r["x"] for r in tr], quality_targets)
    x = [r["x"] for r in va]
    q = quality.predict(x)
    distance, error, radial = geometry_errors(va, geometry)
    eligible = (radial >= 2) & (radial <= 20)
    options = []
    for cut in np.arange(.55, 1., .025):
        keep = (q >= cut) & (distance >= 2) & (distance <= 20)
        match = keep & eligible & (error <= 2)
        n = int(match.sum())
        if n < 10:
            continue
        precision, recall = n/int(keep.sum()), n/int(eligible.sum())
        if precision >= .85:
            options.append((2*precision*recall/(precision+recall), float(cut), keep, match))
    metrics = dict(training=len(tr), positive_training=len(pos), validation=len(va), visible_in_range=int(eligible.sum()))
    if not options:
        return None, metrics
    _, threshold, keep, match = max(options, key=lambda item: item[0])
    error90 = float(np.percentile(abs(distance-radial)[keep & eligible], 90))
    metrics.update(chosen=int(keep.sum()), matched=int(match.sum()), precision=float(match.sum()/keep.sum()),
                   recall=float(match.sum()/eligible.sum()), center_median_m=float(np.median(error[match])),
                   range_error_p90_m=error90)
    heights = [r["height"] for r in pos]
    artifact = dict(threshold=threshold, quality=encode(quality), geometry=encode(geometry), range_m=[2, 20],
                    altitude_m=[max(.1, min(heights)-.15), max(heights)+.15], range_error_p90_m=error90)
    if metric_bus:
        artifact["lateral_center"] = True
        artifact["feature_count"] = len(tr[0]["x"])
    return artifact, metrics


def fit(lab, args, log):
    def read(ids, split):
        samples, headers = [], []
        captures = set()
        for run in ids:
            folder = lab.directory(run)
            header = json.loads((folder/"evaluation.json").read_bytes())
            if (json.loads((folder/"manifest.json").read_bytes())["status"] != "completed" or header["split"] != split
                    or header["detector"] != MODEL_SHA256 or header["source_sha256"] != active["sha256"]):
                raise ValueError("Incompatible or unfinished optical observations")
            if header["checksum"] in captures:
                raise ValueError("Duplicate optical calibration capture")
            captures.add(header["checksum"])
            samples.extend(dict(r, capture=header["dataset"]) for r in json.loads((folder/"optical_samples.json").read_bytes()))
            headers.append(header)
        return samples, headers
    active = lab.read("campus_active.json")
    training, tr = read(args.training, "train")
    validation, va = read(args.validation, "val")
    sources={h.get("person_proposal_model") for h in tr+va}
    supplemental=bool(getattr(args,"person_proposals",False))
    if len(sources)!=1 or bool(next(iter(sources)))!=supplemental:
        raise ValueError("Use matching pedestrian proposal extractions for a supplemental calibration")
    if {b for r in tr for b in r["blocks"]} & {b for r in va for b in r["blocks"]}:
        raise ValueError("Training and validation neighbourhoods overlap")
    classes, metrics = {}, {}
    if args.bus_centre or supplemental:
        previous = lab.road_user_observation(active)
        if previous:
            classes.update(previous["classes"])
        if supplemental and "1" not in classes:
            raise ValueError("Expected the primary pedestrian range model")
    fitted_labels = []
    for label in ((12,) if args.bus_centre else (1,) if supplemental else (1, 2, 9, 12)):
        model, report = fit_class(training, validation, label, args.bus_centre)
        metrics[CLASSES[label]] = report
        if model:
            if supplemental:
                classes["1"]={**classes["1"],"proposal_calibration":dict(model,proposal_run=next(iter(sources)))}
            else:
                classes[str(label)] = model
            fitted_labels.append(label)
    artifact = dict(version=1, source_sha256=active["sha256"], detector=MODEL_SHA256, classes=classes)
    file = log.run_dir/"road_user_model.json"
    file.write_text(json.dumps(artifact, separators=(",", ":")), "utf8")
    report = dict(run_id=log.run_id, sha256=hashlib.sha256(file.read_bytes()).hexdigest(), source_sha256=active["sha256"],
                  training=tr, validation=va, metrics=metrics, detector=MODEL_SHA256,
                  fitted_labels=fitted_labels, candidate_passed=bool(fitted_labels))
    if supplemental:
        report.update(primary=previous["run_id"],person_proposal_model=next(iter(sources)))
    write_json(log.run_dir/"evaluation.json", report)
    return metrics


def extend_bus(lab, candidate, log):
    """Keep the registered estimate when supported, then try the calibrated contour."""
    active = lab.read("campus_active.json")
    base = lab.road_user_observation(active)
    extra = lab.road_user_observation(active, candidate)
    new_report = json.loads((lab.directory(candidate)/"evaluation.json").read_bytes())
    if not base or not extra or not new_report["candidate_passed"] or 12 not in new_report.get("fitted_labels", []):
        raise ValueError("A registered range estimator and a validated bus fit are required")
    native = base["classes"].get("12")
    contour = extra["classes"]["12"]
    if (not native or not native.get("lateral_center") or contour.get("feature_count") != 37
            or "contour_calibration" in contour or base["run_id"] == candidate):
        raise ValueError("Expected a bus primary and a separate contour calibration")
    classes = {**base["classes"], "12": {**native, "contour_calibration": contour}}
    file = log.run_dir/"road_user_model.json"
    artifact = dict(version=1, source_sha256=active["sha256"], detector=MODEL_SHA256, classes=classes)
    file.write_text(json.dumps(artifact, separators=(",", ":")), "utf8")
    report = dict(run_id=log.run_id, sha256=hashlib.sha256(file.read_bytes()).hexdigest(),
                  source_sha256=active["sha256"], detector=MODEL_SHA256, primary=base["run_id"],
                  contour=candidate, component_metrics=new_report["metrics"], candidate_passed=True)
    write_json(log.run_dir/"evaluation.json", report)
    return report


def publish(lab, pairs):
    def evaluation(run):
        folder=lab.directory(run)
        if json.loads((folder/"manifest.json").read_bytes())["status"]!="completed":
            raise ValueError("Unfinished receiver validation")
        return json.loads((folder/"objects.json").read_bytes())

    active=lab.read("campus_active.json")
    previous=lab.read("campus_road_users.json")
    comparisons=[(evaluation(a),evaluation(b)) for a,b in pairs]
    fields=("dataset","sha256","model","selection","split","blocks","exposures","instance_model","lamp_model",
            "street_model","street_labels","lamp_pixels","camera_gap_s","without_appearance","vehicle_heading_model","bus_proposal_model","person_proposal_model","body_centre_estimator")
    run=comparisons[0][1].get("road_user_model")
    model=lab.road_user_observation(active,run) if run else None
    report=json.loads((lab.directory(run)/"evaluation.json").read_bytes()) if model else {}
    if not model or not report["candidate_passed"]:
        raise ValueError("A finished optical calibration is required")
    baseline_id=(previous or {}).get("run_id")
    if report.get("primary", baseline_id)!=baseline_id:
        raise ValueError("The contour extension was staged against a different primary")
    for base,new in comparisons:
        if (any(base.get(k)!=new.get(k) for k in fields) or new["split"]!="val" or new["model"]!=active["sha256"]
                or new["instance_model"]!=MODEL_SHA256 or new.get("road_user_model")!=run
                or base.get("instance_source","optical")!=new.get("instance_source","optical")
                or base.get("native_only",False)!=new.get("native_only",False)
                or (report.get("person_proposal_model") and new.get("person_proposal_model")!=report["person_proposal_model"])
                or base.get("road_user_model")!=baseline_id):
            raise ValueError("Expected paired validations against the currently deployed receiver")
    if len({b["sha256"] for b,_ in comparisons})!=len(comparisons):
        raise ValueError("A validation dataset cannot be counted twice")
    previous_model = lab.road_user_observation(active) if previous else None
    if previous and not previous_model:
        raise ValueError("Cannot verify currently registered classes")
    old_classes = (previous_model or {}).get("classes", {})
    if not old_classes.keys() <= model["classes"].keys() or old_classes == model["classes"]:
        raise ValueError("Calibration must improve a class while preserving existing classes")
    for key, definition in model["classes"].items():
        name=CLASSES[int(key)]
        results=[(b["classes"][name],n["classes"][name]) for b,n in comparisons]
        changed = definition != old_classes.get(key)
        if (changed and sum(n["matched"]-b["matched"] for b,n in results)<=0 or any(n["matched"]<b["matched"] or
                n["duplicates"]>b["duplicates"] or (n["precision"] or 0)<(b["precision"] or 0) for b,n in results)):
            raise ValueError(f"The new estimator has not improved {name} in paired receiver validation")
    with lock(lab.registry/"campus.lock"):
        if lab.read("campus_active.json")["sha256"]!=active["sha256"] or lab.read("campus_road_users.json")!=previous:
            raise RuntimeError("Active models changed during validation")
        if report.get("person_proposal_model") and (lab.read("campus_person_proposals.json") or {}).get("run_id")!=report["person_proposal_model"]:
            raise RuntimeError("The pedestrian outline classifier changed during range validation")
        write_json(lab.registry/"campus_road_users.json",dict(run_id=run,sha256=report["sha256"],comparisons=pairs))
    return dict(published=run,classes=list(model["classes"]),comparisons=pairs)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="command", required=True)
    capture = subs.add_parser("extract")
    capture.add_argument("--dataset", required=True)
    capture.add_argument("--split", choices=["train", "val"], required=True)
    capture.add_argument("--labels", type=int, nargs="+", choices=(1,2,9,12), help="Extract only these detector classes")
    capture.add_argument("--person-proposals",action="store_true",help="Use the registered supplementary pedestrian boxes")
    capture.add_argument("--person-candidate",help="Extract supplemental boxes from a staged pedestrian classifier")
    fitter = subs.add_parser("fit")
    fitter.add_argument("--training", nargs="+", required=True)
    fitter.add_argument("--validation", nargs="+", required=True)
    mode=fitter.add_mutually_exclusive_group()
    mode.add_argument("--bus-centre", action="store_true", help="Keep existing classes and fit the bus centre along and across the image ray")
    mode.add_argument("--person-proposals",action="store_true",help="Calibrate range for supplementary pedestrian boxes")
    extension=subs.add_parser("extend-bus", help="Stage a validated contour estimator for observations the current model declines")
    extension.add_argument("--candidate",required=True)
    publisher=subs.add_parser("publish")
    publisher.add_argument("--pair",action="append",nargs=2,metavar=("BASELINE_VAL","CANDIDATE_VAL"),required=True)
    args = parser.parse_args()
    workspace = ROOT/"data/workspace"
    lab = UrbanPerception(workspace)
    log = RunLogger(workspace, "drone_road_user_"+args.command, vars(args))
    print(log.run_id, flush=True)
    try:
        if args.command=="extract":
            folder=workspace/"datasets/drone_urban"/lab.directory(args.dataset).name
            report=extract(lab,folder,args.split,log,args.labels,args.person_proposals,args.person_candidate)
        elif args.command=="fit":
            report=fit(lab,args,log)
        elif args.command=="extend-bus":
            report=extend_bus(lab,args.candidate,log)
        else:
            report=publish(lab,args.pair)
        log.log("evaluation", "Road-user optical observations", data=report)
        log.finish("completed")
        print(json.dumps(report), flush=True)
    except BaseException as exc:
        log.finish("failed", str(exc))
        raise


if __name__ == "__main__":
    main()
