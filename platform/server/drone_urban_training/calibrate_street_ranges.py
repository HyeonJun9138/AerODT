"""Calibrate RGB instance range and observable size against the photographed street and camera attitude."""
import argparse
import hashlib
import json
import math
import shutil

import numpy as np
from sklearn.ensemble import ExtraTreesRegressor

from intelligence.training.drone_urban.campus_capture import verify_dataset
from intelligence.training.drone_urban.street_instance_frames import LABELS, instance_targets
from intelligence.training.drone_urban.street_range_geometry import body_rays, corrected, features
from user_application.apps.web_dashboard.domains.camera_instances import StreetInstances
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
from .__main__ import ROOT, RunLogger, write_json
from .road_user_observation import encode, overlap


def collect(lab, engine, name, split, log, active, dense):
    folder=lab.workspace/"datasets/drone_urban"/lab.directory(name).name
    records=json.loads((folder/"frames.json").read_bytes())
    checksum=verify_dataset(folder,records)
    rig=json.loads((folder/"campus_capture.json").read_bytes())["calibration"]
    if rig!=engine.rig:
        raise ValueError("Differing fisheye calibration")
    selected=[row for row in records if row["split"]==split and (split!="val" or int(row["block"].split("_")[1])<3)]
    if not selected:
        raise ValueError("Empty source collection")
    data=[]
    for row in selected:
        stem=folder/"frames"/row["stem"]
        pose=row["pose"]
        attitude=(pose["altitude_m"],pose["pitch_deg"],pose["roll_deg"])
        rgb=stem.with_suffix(".jpg").read_bytes()
        tiles,detections=engine.proposals(rgb,[.09]*len(LABELS))
        optical=engine.optical_tiles(lab.campus_mask(rgb,attitude,active,rgba=True)[0]) if dense else [None]*4
        truth=instance_targets(stem.with_suffix(".png"),pose,rig)
        for cam,proposals in enumerate(detections):
            used=set()
            for obs in proposals:
                ch=obs["channel"]
                choices=[]
                for i,obj in enumerate(truth[cam]):
                    if i in used or int(obj[0])!=ch or not obj[-1]:
                        continue
                    _,u,v,w,h,*_=obj
                    # The shared IoU routine uses pixel units and a one-pixel minimum area.
                    box=np.array([u-w/2,v-h/2,u+w/2,v+h/2])*640
                    choices.append((overlap(obs["box"]*640,box),i))
                best,i=max(choices,default=(0,-1))
                target=None
                if best>=.27:
                    used.add(i)
                    obj=truth[cam][i]
                    _,u,v,w,h,dx,dy,distance,height,breadth,_=obj
                    target=[float(u+w*dx),float(v+h*dy),float(distance),float(height),float(breadth)]
                data.append(dict(label=LABELS[ch],cam=cam,h=attitude[0],obs=obs,
                                 x=features(obs,cam,rig,attitude,tiles[cam],optical[cam],LABELS[ch]),target=target))
    header=dict(dataset=name,sha256=checksum,split=split,blocks=sorted({r["block"] for r in selected}),exposures=len(selected),proposals=len(data))
    log.log("capture","Calibrated RGB proposals",data=header)
    print(split,name,len(data),flush=True)
    return data,header


def radial_errors(rows,pred,actual,rig):
    distance=np.asarray([o["range"] for o in pred])
    error=np.full(len(rows),np.inf)
    for cam,mount in enumerate(rig["mounts"]):
        pick=np.array([r["cam"]==cam for r in rows])&(actual[:,2]>0)
        if pick.any():
            a=body_rays(actual[pick,:2],mount,rig["hfov_deg"])*actual[pick,2:3]
            uv=np.asarray([o["uv"] for o in pred])[pick]
            b=body_rays(uv,mount,rig["hfov_deg"])*distance[pick,None]
            error[pick]=np.linalg.norm(a-b,axis=1)
    return distance,error


def fit(train,val,label,rig,dense=False):
    tr=[r for r in train if r["label"]==label]
    va=[r for r in val if r["label"]==label]
    pos=[r for r in tr if r["target"]]
    if len(pos)<28 or sum(r["target"] is not None for r in va)<10:
        return None,dict(training=len(pos),validation=len(va))
    params=dict(n_estimators=36,max_depth=11,min_samples_leaf=4,n_jobs=3,random_state=545703)
    target=[]
    for row in pos:
        obs=row["obs"];u,v,d,h,w=row["target"]
        l,t,r,b=obs["box"]
        target.append([math.log(d/obs["range"]),(u-obs["uv"][0])/(r-l),(v-obs["uv"][1])/(b-t),math.log(h),math.log(w)])
    geometry=ExtraTreesRegressor(**params,bootstrap=True,oob_score=True).fit([r["x"] for r in pos],target)
    out_of_bag=[corrected(r["obs"],p) for r,p in zip(pos,geometry.oob_prediction_)]
    _,training_error=radial_errors(pos,out_of_bag,np.asarray([r["target"] for r in pos]),rig)
    reliable={id(r) for r,e in zip(pos,training_error) if e<=2 and 1<=r["target"][2]<=25}
    quality=ExtraTreesRegressor(**params).fit([r["x"] for r in tr],[int(id(r) in reliable) for r in tr])
    x=[r["x"] for r in va]
    q=quality.predict(x)
    actual=np.array([r["target"] or [0]*5 for r in va])
    pred=[corrected(r["obs"],p) for r,p in zip(va,geometry.predict(x))]
    distance,error=radial_errors(va,pred,actual,rig)
    options=[]
    eligible=(actual[:,2]>=1)&(actual[:,2]<=24)
    for radius in (8,12,16,20,24):
        for cut in np.arange(.56,.996,.015):
            keep=(q>=cut)&(distance>=1)&(distance<=radius)
            correct=keep&eligible&(error<=2)
            match=int(correct.sum())
            if match<8:
                continue
            precision=match/keep.sum()
            recall=match/max(1,eligible.sum())
            if precision>=.86:
                options.append((2*precision*recall/(precision+recall),float(cut),keep,correct,radius))
    summary=dict(positive_training=len(pos),training=len(tr),proposals=len(va),visible=int(eligible.sum()))
    if not options:
        return None,summary
    _,cut,keep,correct,radius=max(options,key=lambda c:c[0])
    err=float(np.percentile(np.abs(distance[keep&eligible]-actual[keep&eligible,2]),90))
    summary.update(threshold=cut,max_range_m=radius,matched=int(correct.sum()),chosen=int(keep.sum()),precision=float(correct.sum()/keep.sum()),
                   range_p90_m=err,centre_median_m=float(np.median(error[correct])))
    limits=[max(.1,min(r["h"] for r in pos)-.15),max(r["h"] for r in pos)+.15]
    return dict(threshold=cut,max_range_m=radius,optical=dense,range_p90_m=max(.05,err),altitude_m=limits,
                quality=encode(quality),geometry=encode(geometry)),summary


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--model",required=True)
    p.add_argument("--train",nargs="+",required=True)
    p.add_argument("--validation",nargs="+",required=True)
    p.add_argument("--dense",action="store_true",help="Use the current lens classification and depth independently of the RGB head")
    args=p.parse_args()
    lab=UrbanPerception(ROOT/"data/workspace")
    log=RunLogger(lab.workspace,"drone_street_range_calibration",vars(args))
    print(log.run_id,flush=True)
    try:
        source=lab.directory(args.model)
        report=json.loads((source/"evaluation.json").read_bytes())
        if json.loads((source/"manifest.json").read_bytes())["status"]!="completed" or report.get("geometry_sha256"):
            raise ValueError("Expected a completed uncalibrated RGB centre model")
        engine=StreetInstances(source/"street_centres.onnx",report,LABELS)
        active=lab.read("campus_active.json")
        if active["sha256"]!=report["source_sha256"]:
            raise ValueError("The source optical model has changed")
        data,headers={},{}
        for split,names in (("train",args.train),("val",args.validation)):
            data[split],headers[split]=[],[]
            for name in names:
                rows,header=collect(lab,engine,name,split,log,active,args.dense)
                data[split].extend(rows)
                headers[split].append(header)
        if {b for row in headers["train"] for b in row["blocks"]}&{b for row in headers["val"] for b in row["blocks"]}:
            raise ValueError("Optical training and validation blocks overlap")
        models,metrics={},{}
        for label in LABELS:
            model,metrics[str(label)]=fit(data["train"],data["val"],label,engine.rig,args.dense)
            if model:
                models[str(label)]=model
        if not models:
            raise ValueError("No category passed metric calibration")
        calibration=log.run_dir/"street_geometry.json"
        calibration.write_text(json.dumps({"version":1,"classes":models},separators=(",",":")),"utf8")
        shutil.copyfile(source/"street_centres.onnx",log.run_dir/"street_centres.onnx")
        result=dict(report,run_id=log.run_id,centre_run=args.model,geometry_sha256=hashlib.sha256(calibration.read_bytes()).hexdigest(),
                    geometry_data=headers,geometry_validation=metrics)
        write_json(log.run_dir/"evaluation.json",result)
        log.finish("completed");print(log.run_id,metrics,flush=True)
    except BaseException as exc:
        log.finish("failed",str(exc))
        raise


if __name__=="__main__":
    main()

