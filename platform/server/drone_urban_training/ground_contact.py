"""Fit and validate optical ground-contact distances for people and bicycles."""

import argparse
import hashlib
import io
import inspect
import json
import re
import shutil
import subprocess
import tempfile
import zlib
from pathlib import Path

import numpy as np
import torch
from PIL import Image

from intelligence.training.drone_urban.campus_capture import digest, verify_dataset
from intelligence.training.drone_urban.ground_contact import calibrate, evaluate, prepare, retains_validation, select, train_class
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
from .__main__ import ROOT, RunLogger, lock, write_json


def read(path):
    return json.loads(path.read_bytes())


def samples(workspace, active, data_id, data_hash, split, optical, progress):
    data=workspace/"datasets/drone_urban"/data_id
    rows=read(data/"frames.json")
    if verify_dataset(data,rows)!=data_hash:
        raise ValueError("Frozen optical data differs from its training reference")
    rows=[r for r in rows if r["split"]==split]
    if not rows:
        return []
    bridge=Path(__file__).with_name("contact_samples.mjs")
    projector=ROOT/"visualization/web"
    recipe="".join(digest(f) for f in [bridge,projector/"fisheye_spatial.js",projector/"camera_ground_contact.js"])
    optical_contract=json.dumps([active["intervals"],active["calibration"]],sort_keys=True)
    key=hashlib.sha256((active["sha256"]+data_hash+optical_contract+recipe+inspect.getsource(samples)
                        +inspect.getsource(UrbanPerception.campus_mask)).encode()).hexdigest()
    cache=workspace/"datasets/drone_urban/ground_contact_predictions"/key
    cache.mkdir(parents=True,exist_ok=True)
    result=cache/(split+".json")
    check=result.with_suffix(".sha256")
    if result.exists() and check.exists() and digest(result)==check.read_text("ascii"):
        return read(result)
    node=shutil.which("node")
    if not node:
        raise RuntimeError("Node.js is required to run the receiver's calibrated projection")
    side=active["size"]
    def lenses(image):
        return image.reshape(2,side,2,side,-1).transpose(0,2,1,3,4).reshape(4,side,side,-1)
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        batch=Path(tmp)
        entries=[]
        for index,row in enumerate(rows):
            stem=data/"frames"/row["stem"]
            pose=row["pose"]
            image,model=optical.campus_mask(stem.with_suffix(".jpg").read_bytes(),
                                           [pose[k] for k in ("altitude_m","pitch_deg","roll_deg")],checkpoint=active)
            if model!=active["run_id"]:
                raise RuntimeError("Camera changed during ground-contact fitting")
            with Image.open(io.BytesIO(image)) as prediction,Image.open(stem.with_suffix(".png")) as truth:
                rgb=np.asarray(prediction.convert("RGB"))
                target=lenses(np.asarray(truth.convert("RGB")))
                intervals=lenses(rgb[2*side:])[:,:,:,[1,0]]
                packed=np.concatenate((lenses(rgb[:2*side]),intervals,target),axis=-1)
            name=data_id.lower()+"-"+row["stem"]
            (batch/(name+".z")).write_bytes(zlib.compress(packed.tobytes(),1))
            entries.append({"id":name,**{k:row[k] for k in ("block","pose")}})
            if (index+1)%50==0:
                progress("optical_frames",dataset=data_id,split=split,count=index+1,total=len(rows))
        write_json(batch/"index.json",{"rig":active["calibration"],"size":side,"rows":entries})
        subprocess.run([node,str(bridge),str(batch)],check=True)
        records=read(batch/"contact_samples.json")
        write_json(result,records)
        check.write_text(digest(result),encoding="ascii")
    return records


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--street-set",nargs="+",required=True,help="Independently captured validation and test runs")
    parser.add_argument("--training-set",nargs="*",default=[],help="Additional captures drawn exclusively from training blocks")
    parser.add_argument("--candidate",help="Qualify a staged camera and its ground-contact estimates together")
    parser.add_argument("--seed",type=int,default=88317)
    args=parser.parse_args()
    run_ids=[*args.street_set,*args.training_set]
    if args.candidate:
        run_ids.append(args.candidate)
    if any(not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}",name) for name in run_ids):
        parser.error("Expected capture run identifiers")
    workspace=ROOT/"data/workspace";registry=workspace/"models/drone_urban";runs=workspace/"logs/runs"
    torch.set_num_threads(2)
    with lock(registry/"campus.lock"):
        previous=read(registry/"campus_active.json")
        active=previous
        if args.candidate:
            staged=read(runs/args.candidate/"campus_candidate.json");active=staged["camera"]
            if (staged["incumbent_sha256"]!=previous["sha256"] or active["run_id"]!=args.candidate
                    or read(runs/args.candidate/"manifest.json")["status"]!="completed"
                    or digest(runs/args.candidate/"model.onnx")!=active["sha256"]):
                raise ValueError("Staged camera no longer matches the running calibration")
        reference=read(runs/active["run_id"]/"evaluation.json")
        logger=RunLogger(workspace,"drone_campus_ground_contact",{"model":active["run_id"],**vars(args)})
        def progress(event,**fields):
            logger.log(event,event,data=fields)
            print(event,fields,flush=True)
        try:
            print(logger.run_id,flush=True)
            route=(reference["dataset"],reference["dataset_sha256"])
            data=workspace/"datasets/drone_urban"
            definition=read(data/route[0]/"campus_capture.json")
            sets=[route];training_sets=[route]
            for name in dict.fromkeys([*args.street_set,*args.training_set]):
                conf=read(data/name/"campus_capture.json");capture=read(runs/name/"capture.json")
                training=name in args.training_set
                purpose="traffic_training" if training else "traffic_holdout"
                if (name==route[0] or (training and name in args.street_set) or conf["purpose"]!=purpose or conf["anchors"]!=definition["anchors"]
                        or conf["calibration"]!=active["calibration"] or capture["dataset"]!=name):
                    raise ValueError("Ground-contact scoring requires separately reserved capture blocks")
                (training_sets if training else sets).append((name,capture["sha256"]))
            optical=UrbanPerception(workspace)
            def load(sources,split):
                return [row for name,checksum in sources for row in
                        samples(workspace,active,name,checksum,split,optical,progress)]
            fitting=load(training_sets,"train")
            reserved=load(sets,"val")
            validation=[r for r in reserved if int(r["block"].split("_")[1])<3]
            calibration=[r for r in reserved if int(r["block"].split("_")[1])>=3]
            models={};report={"parent":active["run_id"],"parent_sha256":active["sha256"],"datasets":dict(sets),
                              "training_sets":dict(training_sets),"classes":{}}
            for label in (1,9):
                training=[r for r in fitting if r["label"]==label]
                model=train_class(training,args.seed+label)
                chosen=select([r for r in validation if r["label"]==label],model) if model else None
                uncertainty=calibrate([r for r in calibration if r["label"]==label],model,chosen) if chosen else None
                report["classes"][label]={"training_candidates":len(training),"selection":chosen,"calibration":uncertainty}
                if chosen and uncertainty:
                    models[label]={**model,"threshold":chosen["threshold"],"fraction":chosen["fraction"],
                                   "interval_factor":uncertainty["factor"]}
                progress("selection",label=label,selected=label in models)
            candidate={"version":1,"run_id":logger.run_id,"source_sha256":active["sha256"],"classes":models}
            # Freeze the validation choice and uncertainty model before scoring the test exposures.
            write_json(logger.run_dir/"model.json",candidate)
            retained={str(k) for k in models}.issuperset(previous.get("ground_contact",{}).get("classes",{}))
            if args.candidate and previous.get("ground_contact"):
                prior=read(runs/previous["ground_contact"]["run_id"]/"evaluation.json")
                for label in previous["ground_contact"]["classes"]:
                    selected=report["classes"][int(label)]["selection"]
                    old=prior["classes"][label]["selection"]["validation"]
                    retained=retained and retains_validation(old,selected)
            if models:
                heldout=load(sets,"test")
                for label,model in models.items():
                    for name,_ in sets:
                        subset=[r for r in heldout if r["label"]==label and r["scene"].startswith(name.lower()+"-")]
                        stats=evaluate(prepare(subset,model),model,model["threshold"],model["fraction"],model["interval_factor"])
                        report["classes"][label].setdefault("test",{})[name]=stats
            report["published"]=bool(models and retained)
            write_json(logger.run_dir/"evaluation.json",report)
            if report["published"]:
                if read(registry/"campus_active.json")["sha256"]!=previous["sha256"]:
                    raise ValueError("The active camera changed before publication")
                write_json(registry/"campus_active.json",{**active,"ground_contact":candidate})
            logger.finish("completed")
            print("ground_contact",list(models),logger.run_id,"published",report["published"],flush=True)
        except BaseException as exc:
            logger.finish("failed",str(exc));raise


if __name__=="__main__":
    main()
