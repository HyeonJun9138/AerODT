"""Score native camera peaks by the number of original pixels occupied by each visible bird."""
import argparse
import json

import numpy as np

from intelligence.training.drone_urban.campus_capture import verify_dataset
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
from .__main__ import ROOT,RunLogger,write_json
from intelligence.training.drone_urban.native_bird_inference import load_bird_candidate
from user_application.apps.web_dashboard.domains.camera_instances import optical_session
from .campus_bird_heatmap import bird_truth
from .street_instances import dataset_path


def size_band(span):
    if span<4:return "1-3"
    if span<8:return "4-7"
    return "8-32" if span<=32 else "33+"


def lens_score(peaks,truth,side):
    items=[]
    for points,distance in truth:
        width,height=(np.ptp(points,axis=0)+1/side)*2048
        span=max(width,height)
        items.append(dict(band=size_band(round(span)),width_px=round(float(width),2),height_px=round(float(height),2),
                          ref_m=distance,matched=False))
    false=[]
    for p in sorted(peaks,key=lambda hit:-hit["q"]):
        options=[(np.linalg.norm((points-[p["u"],p["v"]])*2048,axis=1).min(),i)
                 for i,(points,_) in enumerate(truth) if not items[i]["matched"]]
        gap,idx=min(options,default=(float("inf"),None))
        if gap<=8:
            items[idx].update(matched=True,edge_distance_px=float(gap),peak=p)
        else:false.append(p)
    return items,false


def evaluate(work,lab,run,datasets,split):
    rig=lab.read("campus_active.json")["calibration"]
    model=load_bird_candidate(lab.directory,run,rig,optical_session)
    records=[];sources=[]
    for ds in datasets:
        folder=dataset_path(work,ds)
        frames=json.loads((folder/"frames.json").read_bytes())
        sha=verify_dataset(folder,frames)
        if json.loads((folder/"campus_capture.json").read_bytes())["calibration"]!=rig:
            raise ValueError("Bird graph and source lens calibration differ")
        chosen=[row for row in frames if row["split"]==split and row["native"]]
        if not chosen:raise ValueError("No original exposures in the requested split")
        sources.append(dict(dataset=ds,sha256=sha,blocks=sorted({row["block"] for row in chosen}),exposures=len(chosen)))
        for row in chosen:
            stem=folder/"frames"/row["stem"]
            predictions=model.predict(stem.with_suffix(".native.jpg"))
            # Open instance IDs and visible-pixel depths after inference.
            truths,side=bird_truth(stem,row)
            for cam,truth in enumerate(truths):
                objects,false=lens_score([hit for hit in predictions if hit["cam"]==cam],truth,side)
                records.append(dict(dataset=ds,stem=row["stem"],cam=cam,label_side=side,birds=objects,false=false))
    groups={}
    for side in sorted({r["label_side"] for r in records}):
        subset=[r for r in records if r["label_side"]==side]
        fp=sum(len(r["false"]) for r in subset);birds=[b for r in subset for b in r["birds"]]
        metrics={}
        for interval in ("1-3","4-7","8-32","33+","all"):
            population=[b for b in birds if interval=="all" or b["band"]==interval]
            located=[b for b in population if b["matched"]]
            errors=[abs(b["ref_m"]-b["peak"]["range"]) for b in located]
            metrics[interval]=dict(visible=len(population),matched=len(located),
                recall=len(located)/len(population) if population else None,
                precision_lower_bound=len(located)/(len(located)+fp) if located or fp else None,
                range_mae_m=float(np.mean(errors)) if errors else None,range_within_2m=int(sum(e<=2 for e in errors)))
        groups[side]=dict(lenses=len(subset),false_positives=fp,bands=metrics)
    return dict(model=run,split=split,sources=sources,by_label_resolution=groups,records=records,
                unit="One visible bird per lens exposure; native pixel spans are exact only for 2048 labels.",
                precision_method="For each size band, assign all unmatched peaks to that band for a lower bound. The all row is exact.")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate",required=True)
    parser.add_argument("--dataset",nargs="+",required=True)
    parser.add_argument("--split",choices=["val","test"],default="test")
    args=parser.parse_args()
    if len(set(args.dataset))!=len(args.dataset):parser.error("Duplicate capture")
    work=ROOT/"data/workspace";log=RunLogger(work,"drone_native_bird_pixels",vars(args))
    try:
        report=evaluate(work,UrbanPerception(work),args.candidate,args.dataset,args.split)
        write_json(log.run_dir/"pixels.json",report)
        log.log("evaluation","Scored the original source lenses by visible bird size",data=report["by_label_resolution"])
        log.finish("completed");print(log.run_id,flush=True)
    except BaseException as exc:
        log.finish("failed",str(exc));raise


if __name__=="__main__":
    main()

