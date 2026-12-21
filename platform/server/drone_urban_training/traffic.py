"""Fit a photographic traffic segmenter while retaining calibrated campus optical range."""

import argparse
import json
import random
import re
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F
from torch.utils.data import DataLoader
from torchvision.models.segmentation import LRASPP_MobileNet_V3_Large_Weights

from intelligence.training.drone_urban.campus_capture import CLASSES, digest, verify_dataset
from intelligence.training.drone_urban.campus_training import CampusCameraNet, CampusFrames, export_campus_camera
from intelligence.training.drone_urban.campus_validation import calibrate, evaluate, write_gallery
from intelligence.training.drone_urban.traffic_appearance import (
    CAMPUS_IDS, SOURCE_SHA256, TrafficAppearance, TrafficCrops, choose_thresholds, confusion_by_score,
)
from .__main__ import ROOT, RunLogger, lock, write_json


def fit(workspace, registry, run, args, status):
    previous = json.loads((registry/"campus_active.json").read_bytes())
    parent = run.parent/previous["run_id"]
    reference = json.loads((parent/"evaluation.json").read_bytes())
    directory = workspace/"datasets/drone_urban"/reference["dataset"]
    rows = json.loads((directory/"frames.json").read_bytes())
    if verify_dataset(directory,rows) != reference["dataset_sha256"] or digest(parent/"model.onnx") != previous["sha256"]:
        raise ValueError("Published campus camera or source capture has changed")
    config = json.loads((directory/"campus_capture.json").read_bytes())
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    torch.manual_seed(args.seed); random.seed(args.seed); np.random.seed(args.seed)
    torch.set_num_threads(3)
    scene = CampusCameraNet(config["size"],config["calibration"],config["body_clearance_m"])
    scene.restore(torch.load(parent/"best.pt",map_location="cpu",weights_only=True))
    scene.to(device).eval().requires_grad_(False)
    splits = {s:CampusFrames(directory,rows,s) for s in ("train","val","calibration","test")}
    loaders = {k:DataLoader(s,batch_size=args.batch) for k,s in splits.items() if k!="train"}
    original_val = evaluate(scene,loaders["val"],device)
    near={}
    near_val=None
    if args.street_set:
        field=workspace/"datasets/drone_urban"/args.street_set
        field_config=json.loads((field/"campus_capture.json").read_bytes())
        field_rows=json.loads((field/"frames.json").read_bytes())
        field_log=json.loads((run.parent/field.name/"capture.json").read_bytes())
        if (field_config["purpose"]!="traffic_holdout" or field_config["anchors"]!=config["anchors"]
                or field_config["calibration"]!=config["calibration"] or verify_dataset(field,field_rows)!=field_log["sha256"]):
            raise ValueError("Traffic validation must match the reserved blocks and calibrated cameras")
        near={s:DataLoader(CampusFrames(field,field_rows,s),batch_size=args.batch) for s in ("val","test")}
        near_val=evaluate(scene,near["val"],device)
    old_expert = scene.traffic_appearance
    scene.traffic_appearance = None
    hub = registry/"pretrained"
    torch.hub.set_dir(str(hub))
    weights_url = LRASPP_MobileNet_V3_Large_Weights.COCO_WITH_VOC_LABELS_V1.url
    expert = TrafficAppearance(pretrained=True)
    if digest(hub/"checkpoints"/Path(weights_url).name) != SOURCE_SHA256:
        raise ValueError("Photographic feature checkpoint checksum mismatch")
    expert.to(device)
    if old_expert is not None:
        expert.load_state_dict(old_expert.state_dict())
    splits["train"].augment = False
    extra=None
    training_log=None
    if args.training_set:
        training=workspace/"datasets/drone_urban"/args.training_set
        definition=json.loads((training/"campus_capture.json").read_bytes())
        rows_extra=json.loads((training/"frames.json").read_bytes())
        training_log=json.loads((run.parent/training.name/"capture.json").read_bytes())
        if (definition["purpose"]!="traffic_training" or definition["anchors"]!=config["anchors"]
                or definition["calibration"]!=config["calibration"] or {r["split"] for r in rows_extra}!={"train"}
                or training_log["dataset"]!=training.name or verify_dataset(training,rows_extra)!=training_log["sha256"]):
            raise ValueError("Extra traffic training requires a verified training-only capture on this rig")
        extra=CampusFrames(training,rows_extra,"train")
        extra.augment=False
    crops = TrafficCrops(splits["train"],args.steps*args.batch,extra=extra)
    batches = DataLoader(crops,batch_size=args.batch)
    optimizer = torch.optim.AdamW([
        {"params":expert.network.backbone.parameters(),"lr":.00014},
        {"params":expert.network.classifier.parameters(),"lr":.0008},
    ],weight_decay=.0004)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer,args.epochs,eta_min=.000025)
    weights = torch.tensor([1.,2.6,1.6,4.,3.,1.5,1.8],device=device)
    history, best = [], -1
    best_file = run/"traffic.pt"
    for epoch in range(1,args.epochs+1):
        expert.train()
        loss_sum = 0
        for image,target in batches:
            target = target.to(device)
            logits = expert(image.to(device))
            valid = target!=255
            truth = F.one_hot(target.masked_fill(~valid,0),len(CAMPUS_IDS)).permute(0,3,1,2)[:,1:]*valid[:,None]
            p = logits.softmax(1)[:,1:]*valid[:,None]
            present = truth.sum((0,2,3))>0
            dice = (2*(p*truth).sum((0,2,3))+1)/((p+truth).sum((0,2,3))+1)
            loss = F.cross_entropy(logits,target,weights,ignore_index=255)+.48*((1-dice)*present).sum()/present.sum().clamp(min=1)
            optimizer.zero_grad(set_to_none=True);loss.backward();optimizer.step()
            loss_sum += loss.detach().item()
        schedule.step();expert.eval()
        bins = confusion_by_score(scene,expert,loaders["val"],device)
        selection=bins
        previous_ious = np.array([original_val["iou"][c] or 0 for c in CLASSES])
        if near:
            close_bins=confusion_by_score(scene,expert,near["val"],device)
            # Equal exposure weight for ordinary flight and close road users.
            scale=bins.sum()/close_bins.sum()
            selection=bins+close_bins*scale
            joint=np.array(original_val["confusion"])+np.array(near_val["confusion"])*scale
            hits=joint.diagonal()
            previous_ious=hits/np.maximum(1,joint.sum(0)+joint.sum(1)-hits)
        thresholds,_,scores,route_retained = choose_thresholds(
            selection,bins if near else None,original_val["confusion"] if near else None)
        gain = float(np.mean((scores-previous_ious)[list(CAMPUS_IDS[1:])]))
        eligible = route_retained and gain>.002 and np.all(scores>=previous_ious-.002)
        record = dict(epoch=epoch,loss=loss_sum/args.steps,thresholds=thresholds,
                      traffic_iou_gain=gain,iou=dict(zip(CLASSES,scores.tolist())),eligible=bool(eligible))
        history.append(record); status("validation",**record)
        if eligible and gain>best:
            best = gain
            expert.thresholds.copy_(torch.tensor(thresholds,device=device))
            torch.save(expert.state_dict(),best_file)
    report = dict(run_id=run.name,incumbent_run_id=parent.name,history=history,incumbent_validation=original_val,
                  dataset=directory.name,dataset_sha256=reference["dataset_sha256"],size=config["size"],classes=CLASSES,
                  blocks={k:sorted({r["block"] for r in s.rows}) for k,s in splits.items()},
                  exposures={k:len(s.rows) for k,s in splits.items()},legacy=reference["legacy"],
                  photographic_weights={"url":weights_url,"sha256":SOURCE_SHA256},
                  training_pools={CLASSES[k]:len(v) for k,v in crops.pools.items()},extra_training=training_log,selected=best>=0)
    if best<0:
        write_json(run/"evaluation.json",report)
        return False
    status("calibration")
    expert.load_state_dict(torch.load(best_file,map_location=device,weights_only=True))
    scene.traffic_appearance=expert.eval().requires_grad_(False)
    intervals=calibrate(scene,loaders["calibration"],device)
    report["calibration"]=intervals
    report["validation"]=evaluate(scene,loaders["val"],device,intervals)
    # Only the selected checkpoint sees these sealed blocks.
    report["test"]=evaluate(scene,loaders["test"],device,intervals)
    if near:
        report["street_set"]={**field_log,"validation":evaluate(scene,near["val"],device,intervals),
                              "incumbent_validation":near_val,"test":evaluate(scene,near["test"],device,intervals)}
    write_gallery(scene,splits["test"],device,run/"comparison.jpg")
    scene.traffic_appearance=old_expert
    report["incumbent_test"]=evaluate(scene,loaders["test"],device,{"factors":previous["intervals"]})
    if near:
        report["street_set"]["incumbent_test"]=evaluate(scene,near["test"],device,{"factors":previous["intervals"]})
    scene.traffic_appearance=expert
    report["traffic_thresholds"]=dict(zip((CLASSES[i] for i in CAMPUS_IDS),expert.thresholds.tolist()))
    torch.save(scene.state_dict(),run/"best.pt")
    sample=next(iter(loaders["val"]))
    inputs=(sample[0][:4].float()/255,sample[1][:4],sample[2][:4])
    status("export")
    checksum=export_campus_camera(scene.cpu().eval(),inputs,run/"model.onnx")
    report["sha256"]=checksum
    write_json(run/"evaluation.json",report)
    manifest={k:v for k,v in previous.items() if k!="ground_contact"}
    camera={**manifest,"run_id":run.name,"sha256":checksum,"intervals":intervals["factors"]}
    # A new optical checkpoint must qualify its dependent distances before replacing a calibrated pair.
    write_json(run/"campus_candidate.json",{"camera":camera,"incumbent_sha256":previous["sha256"]})
    if not previous.get("ground_contact"):
        write_json(registry/"campus_active.json",camera)
    return True


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--epochs",type=int,default=9)
    parser.add_argument("--steps",type=int,default=55)
    parser.add_argument("--batch",type=int,default=12)
    parser.add_argument("--seed",type=int,default=6821)
    parser.add_argument("--street-set",help="Run ID produced by capture_street_objects")
    parser.add_argument("--training-set",help="Run ID produced by capture_street_objects --training")
    args=parser.parse_args()
    if min(args.epochs,args.steps,args.batch)<1:
        parser.error("Positive fit dimensions required")
    if any(name and not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}",name) for name in (args.street_set,args.training_set)):
        parser.error("Expected optical capture run identifiers")
    workspace=ROOT/"data/workspace";registry=workspace/"models/drone_urban"
    with lock(registry/"campus.lock"):
        logger=RunLogger(workspace,"drone_campus_traffic_appearance",vars(args))
        def status(phase,**data):
            value={"run_id":logger.run_id,"phase":phase,"epochs":args.epochs,
                   "updated_at":datetime.now(timezone.utc).isoformat(),**data}
            write_json(logger.run_dir/"status.json",value)
            write_json(registry/"campus_status.json",value)
            logger.log(phase,phase,data=data)
            print(phase,data.get("epoch",""),data.get("traffic_iou_gain",""),flush=True)
        try:
            print(logger.run_id,flush=True);status("training")
            selected=fit(workspace,registry,logger.run_dir,args,status)
            published=selected and json.loads((registry/"campus_active.json").read_bytes())["run_id"]==logger.run_id
            status("completed",epoch=args.epochs,published=published,pending_contact=selected and not published)
            logger.finish("completed")
        except BaseException as e:
            status("failed",error=str(e));logger.finish("failed",str(e));raise


if __name__=="__main__":
    main()
