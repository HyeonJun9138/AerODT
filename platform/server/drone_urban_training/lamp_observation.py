"""Fit a distance and optical purity estimate for a visible lamp silhouette."""

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image
from sklearn.ensemble import ExtraTreesRegressor
from sklearn.model_selection import GroupKFold

from intelligence.training.drone_urban.campus_capture import level_vectors, rays, unpack_truth, verify_dataset
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
from solutions.aam.flight_simulation.mission.campus_observation import campus_courses
from .evaluate_object_tracks import StreetReferences, associate
from .__main__ import ROOT, RunLogger, lock, write_json


def lamp_truth(depth,labels,pose,rig,street,directions):
    side=depth.shape[0]//2
    ids=np.zeros(labels.shape,np.int32);parts={}
    for cam,mount in enumerate(rig["mounts"]):
        cy,cx=divmod(cam,2);tile=np.s_[cy*side:(cy+1)*side,cx*side:(cx+1)*side]
        d=np.expm1(depth[tile].astype(float)*np.log(129)/4094)
        mask=(labels[tile]==8)&(d>.25)&(d<33)
        if not mask.any():
            continue
        frd=np.asarray(mount["offset_frd_m"])+directions[cam][mask]*d[mask,None]
        level=level_vectors(frd,pose["pitch_deg"],pose["roll_deg"])
        local=np.stack((level[:,1],-level[:,2],-level[:,0]),axis=1)
        keys=street.identify(8,local,pose);ids[tile][mask]=keys
        for k in np.unique(keys[keys>0]):
            parts.setdefault(k,[]).append(local[keys==k])
    centres={}
    for k,rows in parts.items():
        points=np.concatenate(rows)
        if len(points)>=12:
            lo,hi=np.percentile(points,[2,98],axis=0)
            centres[k]=((lo+hi)/2,hi[1]-lo[1])
    return ids,centres


def samples(directory, split, lab, active, scratch, progress, pixels=None):
    rows=json.loads((directory/"frames.json").read_bytes())
    sha=verify_dataset(directory,rows)
    rows=[r for r in rows if r["split"]==split and (split!="val" or int(r["block"].split("_")[-1])<3)]
    if not rows:
        raise ValueError(f"No {split} exposures")
    side=active["size"]
    site,courses=campus_courses(ROOT/"data/simulation/drone")
    street=StreetReferences(site,np.asarray(courses["campus_loop"].launch_ne_m))
    directions=rays(side)
    mask=scratch/"optical.rgba"
    records=[]
    with subprocess.Popen(["node",str(ROOT/"intelligence/training/drone_urban/replay_object_tracks.mjs")],
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding="utf8") as node:
        try:
            for n,row in enumerate(rows):
                stem=directory/"frames"/row["stem"]
                pose=row["pose"]
                jpeg=stem.with_suffix(".jpg").read_bytes()
                optical,_=lab.campus_mask(jpeg,(pose["altitude_m"],pose["pitch_deg"],pose["roll_deg"]),active,rgba=True)
                if pixels:
                    optical=pixels.apply(jpeg,optical)
                mask.write_bytes(optical)
                request=dict(operation="lamp_features",group=directory.name,rig=active["calibration"],side=side,
                             pose={**pose,"height_m":pose["altitude_m"]},packed=str(mask))
                node.stdin.write(json.dumps(request)+"\n");node.stdin.flush()
                candidates=json.loads(node.stdout.readline())
                with Image.open(stem.with_suffix(".png")) as image:
                    depth,labels,_=unpack_truth(np.asarray(image.convert("RGB")))
                ids,centres=lamp_truth(depth,labels,pose,active["calibration"],street,directions)
                for candidate in candidates:
                    cam=candidate["cam"];cy,cx=divmod(cam,2)
                    y,x=np.divmod(candidate["indices"],side);y+=cy*side;x+=cx*side
                    keys,counts=np.unique(ids[y,x],return_counts=True)
                    key=max((int(k) for k in keys if k in centres),key=lambda k:counts[keys==k][0],default=0)
                    ray=np.asarray(candidate["ray"]);origin=np.asarray(candidate["origin"])
                    centre,h=centres.get(key,(np.zeros(3),0.))
                    radial=np.linalg.norm((centre-origin)[[0,2]])/max(.05,np.linalg.norm(ray[[0,2]]))
                    agl=pose["altitude_m"]
                    records.append((candidate["features"],float((ids[y,x]==key).mean()) if key else 0.,
                                    radial,centre[1]+agl,h,ray,origin,agl,centre,row["block"]))
                if (n+1)%100==0:
                    progress(split,n+1,len(rows))
        finally:
            node.stdin.close()
        if node.wait():
            raise RuntimeError("Lamp extractor failed")
    return records,dict(dataset=directory.name,sha256=sha,exposures=len(rows),components=len(records),
                        blocks=sorted({r["block"] for r in rows}))


def encode(forest):
    result=[]
    for estimator in forest.estimators_:
        tree=estimator.tree_;nodes=[]
        for i,feature in enumerate(tree.feature):
            if feature<0:
                nodes.append([round(float(tree.value[i].item()),7)])
            else:
                nodes.append([int(feature),float(tree.threshold[i]),int(tree.children_left[i]),int(tree.children_right[i])])
        result.append(nodes)
    return result


def localization_targets(features, good, distance, height, rays, origins, agl, centres, blocks, options):
    """Teach the confidence head which silhouettes can place a lamp on a new street."""
    targets=np.zeros(len(features),dtype=float)
    folds=GroupKFold(n_splits=min(5,len(np.unique(blocks))))
    for train,holdout in folds.split(features,groups=blocks):
        train=train[good[train]]
        holdout=holdout[good[holdout]]
        if not len(train) or not len(holdout):
            continue
        model=ExtraTreesRegressor(**options).fit(features[train],np.column_stack((np.log(distance[train]),height[train])))
        estimate=model.predict(features[holdout])
        points=origins[holdout]+np.exp(estimate[:,:1])*rays[holdout]
        points[:,1]=estimate[:,1]-agl[holdout]
        targets[holdout]=np.linalg.norm(points-centres[holdout],axis=1)<=2
    return targets


def publish(workspace,validation_id,baseline_id):
    lab=UrbanPerception(workspace)
    def score(run_id):
        folder=lab.directory(run_id)
        if json.loads((folder/"manifest.json").read_bytes())["status"]!="completed":
            raise ValueError("Incomplete object evaluation")
        return json.loads((folder/"objects.json").read_bytes())
    current,baseline=score(validation_id),score(baseline_id)
    if current.get("lamp_pixels") or baseline.get("lamp_pixels"):
        raise ValueError("A staged RGB segmentation requires joint receiver qualification before publication")
    fields=("dataset","sha256","model","selection","split","blocks","exposures","instance_model","instance_source",
            "native_only","street_model","street_labels","road_user_model","camera_gap_s","without_appearance")
    if (current["split"]!="val" or any(current.get(k)!=baseline.get(k) for k in fields)
            or [s["stem"] for s in current["samples"]]!=[s["stem"] for s in baseline["samples"]]):
        raise ValueError("Lamp publication requires comparable validation exposures")
    run=current["lamp_model"]
    report=json.loads((lab.directory(run)/"evaluation.json").read_bytes())
    result=current["classes"]["street_lamp"]
    old=baseline["classes"]["street_lamp"]
    if (not report["candidate_passed"] or (result["precision"] or 0)<.8 or result["matched"]<10
            or result["matched"]<=old["matched"] or (result["precision"] or 0)<(old["precision"] or 0)):
        raise ValueError("Lamp 3D precision or recall did not qualify on validation")
    with lock(lab.registry/"campus.lock"):
        active=lab.read("campus_active.json")
        primary=lab.lamp_observation(active)
        published=lab.read("campus_lamps.json") or {}
        if ((primary or {}).get("run_id")==run and published.get("validation")==validation_id
                and published.get("baseline")==baseline_id):
            print(run,flush=True)
            return
        if baseline.get("lamp_model")!=(primary or {}).get("run_id") or (
                report.get("primary_geometry") and report["primary_geometry"]!=baseline.get("lamp_model")):
            raise ValueError("The deployed lamp model has changed since this comparison")
        if (report["source_sha256"]!=active["sha256"] or current["model"]!=active["sha256"]
                or not lab.lamp_observation(active,run)):
            raise ValueError("Optical model differs from the validated detector")
        write_json(lab.registry/"campus_lamps.json",dict(run_id=run,sha256=report["sha256"],
                   validation=validation_id,baseline=baseline_id))
    print(run,flush=True)


def select_receiver_threshold(lab, parent, runs, log):
    """Use fused observations from validation flights to stage a threshold for full replay."""
    folder=lab.directory(parent)
    report=json.loads((folder/"evaluation.json").read_bytes())
    active=lab.read("campus_active.json")
    model=lab.lamp_observation(active,parent)
    if not model or not report["candidate_passed"]:
        raise ValueError("A fitted, validated lamp geometry model is required")
    if model.get("supplement"):
        raise ValueError("Select each calibration threshold before pairing models")
    frames=[]
    for run in runs:
        evaluated=lab.directory(run)
        data=json.loads((evaluated/"objects.json").read_bytes())
        if (json.loads((evaluated/"manifest.json").read_bytes())["status"]!="completed" or data["split"]!="val"
                or data["lamp_model"]!=parent or data["model"]!=active["sha256"] or data.get("lamp_pixels")!=model.get("lamp_pixels")):
            raise ValueError("Use completed validation runs from this optical and geometry model")
        frames.append([([dict(p=np.asarray(g["p"])) for g in row["visible_instances"] if g["label"]==8],
                        [o for o in row["observed_objects"] if o["label"]==8]) for row in data["samples"]])
    choices=[]
    for t in np.arange(model["threshold"],1.0001,.005):
        results=[]
        for series in frames:
            matched=predicted=0
            for truth,observed in series:
                kept=[o for o in observed if o["positionKind"]!="lamp_optical" or o["q"]>=t]
                matched+=len(associate(truth,kept)[0])
                predicted+=len(kept)
            results.append((matched,predicted))
        if all(n>=5 and n/m>=.8 for n,m in results):
            choices.append((sum(n for n,_ in results),-sum(m for _,m in results),-t,results))
    if not choices:
        raise ValueError("No display threshold met validation precision across these runs")
    _,_,negative_threshold,results=max(choices)
    model.pop("run_id")
    model["threshold"]=float(-negative_threshold)
    path=log.run_dir/"lamp_model.json"
    path.write_text(json.dumps(model,separators=(",",":")),"utf8")
    report.update(run_id=log.run_id,parent_geometry=parent,sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                  threshold_selection=dict(runs=runs,estimated_counts=results,threshold=model["threshold"]))
    write_json(log.run_dir/"evaluation.json",report)
    log.log("selection","Filtered validation tracks; full receiver replay required",data=report["threshold_selection"])


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--training-set",nargs="+")
    mode.add_argument("--publish-validation",help="Select a calibrated model using a completed receiver validation")
    mode.add_argument("--select-receiver-threshold",help="Stage a new confidence threshold from validation receiver tracks")
    mode.add_argument("--stage-extension",help="Use this second geometry fit on silhouettes rejected by the active fit")
    parser.add_argument("--agreement-m",type=float,help="Require both estimates of a rescued silhouette's 3D centre to agree within these metres")
    parser.add_argument("--receiver-validation",nargs="+",help="Completed validation replays of the same geometry model")
    parser.add_argument("--validation-set")
    parser.add_argument("--lamp-pixels",help="Stage a calibration from this trained RGB lamp mask")
    parser.add_argument("--localization-confidence",action="store_true",help="Fit confidence to held-out training-block 3D placement errors")
    parser.add_argument("--baseline",help="Comparable previous receiver validation")
    args=parser.parse_args()
    if args.agreement_m is not None and (not args.stage_extension or not 0<args.agreement_m<=2):
        parser.error("Use a positive agreement distance within the 2 m localization gate with --stage-extension")
    identifiers=[*(args.training_set or []),args.publish_validation,args.validation_set,args.baseline,args.lamp_pixels,
                 args.select_receiver_threshold,args.stage_extension,*(args.receiver_validation or [])]
    if not all(re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}",x) for x in identifiers if x):
        parser.error("Expected dataset run identifiers")
    workspace=ROOT/"data/workspace"
    if args.publish_validation:
        if not args.baseline:
            parser.error("--publish-validation requires --baseline")
        publish(workspace,args.publish_validation,args.baseline)
        return
    if args.select_receiver_threshold and not args.receiver_validation:
        parser.error("Supply validation replays for threshold selection")
    if args.training_set and not args.validation_set:
        parser.error("--training-set requires --validation-set")
    lab=UrbanPerception(workspace);active=lab.read("campus_active.json")
    log=RunLogger(workspace,"drone_lamp_observation_fit",vars(args))
    print(log.run_id,flush=True)
    try:
        if args.stage_extension:
            incumbent=lab.lamp_observation(active)
            extra=lab.lamp_observation(active,args.stage_extension)
            report=json.loads((lab.directory(args.stage_extension)/"evaluation.json").read_bytes())
            if (not incumbent or not extra or not report["candidate_passed"] or incumbent.get("supplement")
                    or extra.get("supplement") or incumbent.get("lamp_pixels")!=extra.get("lamp_pixels")):
                raise ValueError("Pair two validated geometry models for the same camera silhouettes")
            incumbent_id=incumbent.pop("run_id")
            extra.pop("run_id")
            path=log.run_dir/"lamp_model.json"
            if args.agreement_m is not None:
                incumbent["agreement_m"]=args.agreement_m
            path.write_text(json.dumps(dict(incumbent,supplement=extra),separators=(",",":")),"utf8")
            report.update(run_id=log.run_id,primary_geometry=incumbent_id,supplement_geometry=args.stage_extension,
                          sha256=hashlib.sha256(path.read_bytes()).hexdigest())
            write_json(log.run_dir/"evaluation.json",report)
            log.finish("completed")
            return
        if args.select_receiver_threshold:
            select_receiver_threshold(lab,args.select_receiver_threshold,args.receiver_validation,log)
            log.finish("completed")
            return
        pixels=None
        if args.lamp_pixels:
            from .lamp_pixels import LampPixelCandidate
            pixels=LampPixelCandidate(lab.directory(args.lamp_pixels),active)
        folder=workspace/"datasets/drone_urban"
        with TemporaryDirectory(dir=log.run_dir) as temp:
            def progress(split,n,total):
                log.log("observations",split,data={"frames":n,"total":total})
            tr,training_sets=[],[]
            for name in args.training_set:
                records,source=samples(folder/name,"train",lab,active,Path(temp),progress,pixels)
                tr.extend(records)
                training_sets.append(source)
            va,validation=samples(folder/args.validation_set,"val",lab,active,Path(temp),progress,pixels)
        if any(set(source["blocks"])&set(validation["blocks"]) for source in training_sets):
            raise ValueError("Training and validation blocks overlap")
        training=training_sets[0] if len(training_sets)==1 else dict(
            datasets=[s["dataset"] for s in training_sets], components=len(tr),
            exposures=sum(s["exposures"] for s in training_sets),blocks=sorted({b for s in training_sets for b in s["blocks"]}))
        features,purity,dist,centre_height,extent,rays,origins,heights,centres,blocks=map(np.asarray,zip(*tr))
        good=(purity>=.6)&(dist>=1)&(dist<=35)
        if good.sum()<40:
            raise ValueError("Insufficient training silhouettes")
        opts=dict(n_estimators=18,max_depth=7,min_samples_leaf=5,n_jobs=2,random_state=7413)
        target=(purity>=.6).astype(float)
        if args.localization_confidence:
            opts.update(n_estimators=40,max_depth=11,min_samples_leaf=4)
            target=localization_targets(features,good,dist,centre_height,rays,origins,heights,centres,blocks,opts)
        detector=ExtraTreesRegressor(**opts).fit(features,target)
        depth=ExtraTreesRegressor(**opts).fit(features[good],np.log(dist[good]))
        level=ExtraTreesRegressor(**opts).fit(features[good],centre_height[good])
        span=ExtraTreesRegressor(**opts).fit(features[good],extent[good])
        x,y,r,_,_,ray,origin,agl,centre,_=map(np.asarray,zip(*va));prob=detector.predict(x);estimate=np.exp(depth.predict(x))
        position=origin+estimate[:,None]*ray
        position[:,1]=level.predict(x)-agl
        error=np.linalg.norm(position-centre,axis=1)
        pos=(y>=.6)&(r>=1)&(r<=35)
        choices=[]
        thresholds=np.unique(prob[prob>=.5]) if args.localization_confidence else np.arange(.5,.95,.025)
        for t in thresholds:
            chosen=(prob>=t)&(estimate<=30);match=chosen&pos&(error<=2)
            if match.sum()<10:
                continue
            precision=float(match.sum()/chosen.sum());recall=float(match.sum()/max(1,pos.sum()))
            if precision<.85:
                continue
            before=float(np.median(abs(np.expm1(x[match,0])-r[match])))
            after=float(np.median(abs(estimate[match]-r[match])))
            choices.append((2*precision*recall/(precision+recall),float(t),dict(positive=int(pos.sum()),kept=int(chosen.sum()),matched=int(match.sum()),
                            precision=precision,recall=recall,optical_median_m=before,fitted_median_m=after,
                            visible_center_median_m=float(np.median(error[match])))))
        score,threshold,metrics=max(choices or [(0.,1.,{})],key=lambda a:a[0])
        artifact=dict(version=2,source_sha256=active["sha256"],threshold=threshold,purity=encode(detector),log_range=encode(depth),
                      center_agl=encode(level),visible_height=encode(span))
        path=log.run_dir/"lamp_model.json"
        if args.lamp_pixels:
            artifact["lamp_pixels"]=args.lamp_pixels
        path.write_text(json.dumps(artifact,separators=(",",":")),"utf8")
        report=dict(run_id=log.run_id,source_sha256=active["sha256"],sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                    training=training,training_sets=training_sets,validation=validation,candidate_metrics=metrics,
                    candidate_passed=bool(score and metrics["fitted_median_m"]<metrics["optical_median_m"]))
        write_json(log.run_dir/"evaluation.json",report)
        log.log("validation","Frozen lamp silhouette evaluation",data=metrics)
        log.finish("completed");print(json.dumps(metrics),flush=True)
    except BaseException as exc:
        log.finish("failed",str(exc));raise


if __name__=="__main__":
    main()

