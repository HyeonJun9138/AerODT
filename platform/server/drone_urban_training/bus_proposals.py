"""Fit a campus bus classifier on the frozen detector's unused RGB proposals."""
import argparse
from collections import Counter
import hashlib
import json

import numpy as np
from PIL import Image
from sklearn.ensemble import ExtraTreesRegressor

from intelligence.training.drone_urban.bus_proposals import box_iou, bus_regions, pedestrian_views, same_proposal
from intelligence.training.drone_urban.campus_capture import unpack_truth, verify_dataset
from user_application.apps.web_dashboard.domains.camera_instances import CameraInstances, MODEL_NAME, MODEL_SHA256
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
from .__main__ import ROOT, RunLogger, lock, write_json
from .road_user_observation import encode


def read(path):
    return json.loads(path.read_bytes())


def extract(lab, dataset, split, log, subject="bus",rotate_down=False):
    label=1 if subject=="person" else 12
    folder=lab.workspace/"datasets/drone_urban"/lab.directory(dataset).name
    frames=read(folder/"frames.json")
    checksum=verify_dataset(folder, frames)
    active=lab.read("campus_active.json")
    if read(folder/"campus_capture.json")["calibration"]!=active["calibration"]:
        raise ValueError("Dataset calibration differs from the receiver")
    frames=[f for f in frames if f["split"]==split and (split!="val" or int(f["block"].split("_")[1])<3)]
    if not frames:
        raise ValueError("No exposures in selected split")
    detector=CameraInstances(lab.registry/"pretrained"/MODEL_NAME)
    records=[]
    for n,frame in enumerate(frames):
        stem=folder/"frames"/frame["stem"]
        with Image.open(stem.with_suffix(".jpg")) as source:
            atlas=source.convert("RGB")
        size=atlas.width//2
        proposals=[]
        for cam in range(4):
            y,x=divmod(cam,2)
            tile=atlas.crop((x*size,y*size,(x+1)*size,(y+1)*size))
            output=detector.predict_lens(tile)
            accepted=detector.decode(output,cam)
            regions=(pedestrian_views(detector,tile,cam,output,accepted,rotate_down) if subject=="person" else
                     bus_regions(tile,cam,output,detector.corners,accepted))
            proposals.extend((cam,bounds,features,category) for bounds,features,category in regions)
        if proposals:
            with Image.open(stem.with_suffix(".png")) as image:
                _,labels,ids=unpack_truth(image.convert("RGB"))
            refs={}
            for cam in {p[0] for p in proposals}:
                y,x=divmod(cam,2)
                kinds=labels[y*size:(y+1)*size,x*size:(x+1)*size]
                keys=ids[y*size:(y+1)*size,x*size:(x+1)*size]
                valid=(keys>0)&np.isin(kinds,(1,) if subject=="person" else (2,11,12))
                refs[cam]=[]
                for key in np.unique(keys[valid]):
                    py,px=np.nonzero(valid&(keys==key))
                    box=np.array([px.min(),py.min(),px.max()+1,py.max()+1])*640/size
                    refs[cam].append((int(key),int(kinds[py[0],px[0]]),box))
            for cam,box,features,category in proposals:
                iou,key,kind=max(((box_iou(box,ref),k,label) for k,label,ref in refs[cam]),default=(0,0,0))
                records.append(dict(stem=frame["stem"],block=frame["block"],cam=cam,box=box,x=features.tolist(),
                                    category=category,key=key if iou>=.35 else 0,kind=kind if iou>=.35 else 0))
        if (n+1)%200==0:
            log.log("capture",split,data=dict(completed=n+1,exposures=len(frames)))
    write_json(log.run_dir/"proposals.json",records)
    header=dict(dataset=dataset,split=split,checksum=checksum,exposures=len(frames),source=active["sha256"],
                detector=MODEL_SHA256,blocks=sorted({f["block"] for f in frames}),proposals=len(records),
                subject=subject,rotate_down=rotate_down,**{"correct_"+subject:sum(r["kind"]==label for r in records)})
    write_json(log.run_dir/"extraction.json",header)
    return header


def fit(lab, training, validation, log, subject="bus"):
    label=1 if subject=="person" else 12
    active=lab.read("campus_active.json")
    def load(ids,split):
        rows,headers=[],[]
        for run in ids:
            folder=lab.directory(run)
            h=read(folder/"extraction.json")
            if (read(folder/"manifest.json")["status"]!="completed" or h["split"]!=split or
                    h.get("subject","bus")!=subject or h["detector"]!=MODEL_SHA256 or h["source"]!=active["sha256"]):
                raise ValueError("Incompatible proposal extraction")
            if any(r["checksum"]==h["checksum"] for r in headers):
                raise ValueError("Repeated camera capture")
            headers.append(h)
            rows.extend(dict(r,dataset=h["dataset"]) for r in read(folder/"proposals.json"))
        return rows,headers
    tr,train=load(training,"train")
    va,val=load(validation,"val")
    views={h.get("rotate_down",False) for h in train+val}
    if len(views)!=1:raise ValueError("Incompatible lens rotations across captures")
    rotate_down=views.pop()
    if {b for h in train for b in h["blocks"]}&{b for h in val for b in h["blocks"]}:
        raise ValueError("Training and validation blocks overlap")
    network=ExtraTreesRegressor(n_estimators=48,max_depth=12,min_samples_leaf=3,n_jobs=2,random_state=34179)
    network.fit([r["x"] for r in tr],[float(r["kind"]==label) for r in tr])
    prob=network.predict([r["x"] for r in va])
    options=[]
    for cut in np.arange(.50,.991,.025):
        selected=[r for r,q in zip(va,prob) if q>=cut]
        if rotate_down:
            # Apply the receiver's cross-view nonmaximum suppression before counting.
            kept={}
            for idx in np.argsort(-np.rint(prob*255),kind="stable"):
                if prob[idx]<cut:continue
                row=va[idx];group=kept.setdefault((row["dataset"],row["stem"],row["cam"]),[])
                if not any(same_proposal(row["box"],v["box"],row["x"][-1],v["x"][-1]) for v in group):group.append(row)
            selected=[row for group in kept.values() for row in group]
        good=[r for r in selected if r["kind"]==label]
        unique={(r["dataset"],r["stem"],r["cam"],r["key"]) for r in good}
        if len(unique)>=12 and len(unique)>=.9*len(selected) and len({r["block"] for r in good})>=2:
            options.append((len(unique),len(unique)/len(selected),float(cut)))
    report=dict(training=train,validation=val,training_candidates=len(tr),validation_candidates=len(va),
                subject=subject,rotate_down=rotate_down,**{"validation_"+subject+"_proposal_classes":dict(Counter(r["category"] for r in va if r["kind"]==label))},
                candidate_passed=bool(options),detector=MODEL_SHA256,source_sha256=active["sha256"])
    if options:
        n,precision,cut=max(options)
        file=log.run_dir/(subject+"_proposals.json")
        file.write_text(json.dumps(dict(version=1,source_sha256=active["sha256"],detector=MODEL_SHA256,
                                        trees=encode(network),threshold=cut,rotate_down=rotate_down),separators=(",",":")),"utf8")
        report.update(threshold=cut,matched_validation_proposals=n,validation_precision=precision,
                      sha256=hashlib.sha256(file.read_bytes()).hexdigest())
    write_json(log.run_dir/"evaluation.json",report)
    return report


def qualify(lab,candidate,pairs,publish,subject="bus"):
    active=lab.read("campus_active.json")
    filename=subject+"_proposals.json"
    registry_name="campus_"+filename
    prior=lab.read(registry_name)
    other="bus" if subject=="person" else "person"
    other_pointer=lab.read("campus_"+other+"_proposals.json")
    road=lab.read("campus_road_users.json")
    street=lab.read("campus_street_instances.json")
    source=lab._observation_model(active,candidate,registry_name,filename)
    report=read(lab.directory(candidate)/"evaluation.json")
    if not source or source["detector"]!=MODEL_SHA256 or not report["candidate_passed"] or report.get("subject","bus")!=subject:
        raise ValueError("Expected a validated proposal classifier")
    baseline,candidates=[],[]
    fields=("dataset","sha256","blocks","split","selection","exposures","model","instance_source","instance_model",
            "lamp_model","lamp_pixels","bird_heatmap","street_model","street_labels","road_user_model","without_appearance","camera_gap_s","native_only","body_centre_estimator",other+"_proposal_model")
    for a,b in pairs:
        def evaluation(run):
            folder=lab.directory(run)
            if read(folder/"manifest.json")["status"]!="completed":
                raise ValueError("Unfinished receiver validation")
            return read(folder/"objects.json")
        old,new=evaluation(a),evaluation(b)
        if (any(old.get(k)!=new.get(k) for k in fields) or new["split"]!="val" or new["model"]!=active["sha256"]
                or new["instance_source"]!="optical" or new["instance_model"]!=MODEL_SHA256
                or new["road_user_model"]!=(road or {}).get("run_id") or new["street_model"]!=(street or {}).get("run_id")
                or new.get(other+"_proposal_model")!=(other_pointer or {}).get("run_id")
                or new.get(subject+"_proposal_model")!=candidate or old.get(subject+"_proposal_model")!=(prior or {}).get("run_id")):
            raise ValueError("Expected paired validations against the current receiver")
        baseline.append(old);candidates.append(new)
    if len(pairs)<2 or len({r["sha256"] for r in baseline})!=len(pairs):
        raise ValueError("Independent validation captures are required")
    def totals(rows):
        return {k:sum(r["classes"][subject][k] for r in rows) for k in
                ("truth","predicted","matched","duplicates","detected_2d","actor_centres_located")}
    a,b=totals(baseline),totals(candidates)
    checks=dict(outlines=b["detected_2d"]>a["detected_2d"],physical_centres=b["actor_centres_located"]>a["actor_centres_located"],
                located=b["matched"]>a["matched"],precision=b["matched"]*a["predicted"]>=a["matched"]*b["predicted"],
                duplicates=b["duplicates"]<=a["duplicates"])
    for label in ("car","van","person","bicycle","bus"):
        checked=[(x["classes"][label],y["classes"][label]) for x,y in zip(baseline,candidates)]
        checks[label]=all(y["matched"]>=x["matched"] and y["duplicates"]<=x["duplicates"] for x,y in checked)
    passed=all(checks.values())
    if publish and passed:
        with lock(lab.registry/"campus.lock"):
            if (lab.read("campus_active.json")!=active or lab.read("campus_street_instances.json")!=street or
                    lab.read("campus_road_users.json")!=road or lab.read(registry_name)!=prior or
                    lab.read("campus_"+other+"_proposals.json")!=other_pointer):
                raise ValueError("Receiver models changed during validation")
            write_json(lab.registry/registry_name,dict(run_id=candidate,sha256=report["sha256"],
                       source_sha256=active["sha256"],road=road["run_id"],street=street["run_id"],pairs=pairs))
    return dict(candidate=candidate,baseline=a,trial=b,checks=checks,passed=passed,published=publish and passed,pairs=pairs)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    subs=parser.add_subparsers(dest="operation",required=True)
    capture=subs.add_parser("extract")
    capture.add_argument("--dataset",required=True)
    capture.add_argument("--split",choices=["train","val"],required=True)
    capture.add_argument("--rotate-down",action="store_true",help="Re-examine the lower pedestrian camera at three quarter turns")
    train=subs.add_parser("fit")
    train.add_argument("--training",nargs="+",required=True)
    train.add_argument("--validation",nargs="+",required=True)
    check=subs.add_parser("qualify")
    for operation in (capture,train,check):
        operation.add_argument("--subject",choices=("bus","person"),default="bus")
    check.add_argument("--candidate",required=True)
    check.add_argument("--pair",nargs=2,action="append",required=True,metavar=("BASELINE","CANDIDATE"))
    check.add_argument("--publish",action="store_true")
    args=parser.parse_args()
    if getattr(args,"rotate_down",False) and args.subject!="person":parser.error("--rotate-down requires --subject person")
    lab=UrbanPerception(ROOT/"data/workspace")
    log=RunLogger(lab.workspace,"drone_"+getattr(args,"subject","bus")+"_proposals_"+args.operation,vars(args))
    print(log.run_id,flush=True)
    try:
        if args.operation=="extract":
            result=extract(lab,args.dataset,args.split,log,args.subject,args.rotate_down)
        elif args.operation=="fit":
            result=fit(lab,args.training,args.validation,log,args.subject)
        else:
            result=qualify(lab,args.candidate,args.pair,args.publish,args.subject)
            write_json(log.run_dir/"qualification.json",result)
        log.log("evaluation",args.operation,data=result)
        log.finish("completed")
    except BaseException as error:
        log.finish("failed",str(error))
        raise


if __name__=="__main__":
    main()
