"""Train a fisheye instance model, evaluate its visible geometry and stage it for receiver trials."""
import argparse
import hashlib
import json
import re

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from intelligence.training.drone_urban.street_instance_frames import LABELS, SIDE, prepare
from intelligence.training.drone_urban.street_instances import train
from .__main__ import ROOT, RunLogger, write_json


class OpticalOutput(nn.Module):
    def __init__(self, network):
        super().__init__()
        self.network = network

    def forward(self, rgb):
        logits, geometry = self.network(rgb)
        prob = logits.sigmoid()
        peaks = prob*(prob==F.max_pool2d(prob,3,1,1))
        return peaks,geometry


def dataset_path(work, name):
    if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}",name):
        raise ValueError("Invalid dataset name")
    return work/"datasets/drone_urban"/name


def collect(work, datasets, split, rig, log, seed):
    images, targets, records = [], [], []
    for name in datasets:
        frames, truth, source = prepare(dataset_path(work,name),split,rig,seed)
        images.extend(frames)
        targets.extend(truth)
        records.append(source)
        log.log("dataset",split,data=source)
        print(split,name,len(frames),source["objects"],flush=True)
    return (images,targets),records


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train",nargs="+",required=True)
    parser.add_argument("--validation",nargs="+",required=True)
    parser.add_argument("--epochs",type=int,default=16)
    parser.add_argument("--steps",type=int,default=64)
    parser.add_argument("--batch",type=int,default=32)
    parser.add_argument("--seed",type=int,default=610471)
    parser.add_argument("--selection-labels",type=int,nargs="+",choices=LABELS,default=LABELS,
                        help="Give each eligible object class an equal vote when selecting a checkpoint")
    args=parser.parse_args()
    if min(args.epochs,args.steps,args.batch)<1:
        parser.error("Training counts must be positive")
    work=ROOT/"data/workspace"
    active=json.loads((work/"models/drone_urban/campus_active.json").read_bytes())
    log=RunLogger(work,"drone_street_instance_training",vars(args))
    print(log.run_id,flush=True)
    try:
        tr,train_records=collect(work,args.train,"train",active["calibration"],log,args.seed)
        va,val_records=collect(work,args.validation,"val",active["calibration"],log,args.seed)
        if {b for row in train_records for b in row["blocks"]} & {b for row in val_records for b in row["blocks"]}:
            raise ValueError("Training and validation blocks overlap")
        def progress(epoch,loss,score,report):
            log.log("epoch","Optical centres and ranges",data=dict(epoch=epoch,loss=loss,score=score,classes=report))
            print(epoch,round(loss,3),round(score,3),flush=True)
        network,metrics,epoch=train(tr,va,args.epochs,args.steps,args.batch,args.seed,progress,args.selection_labels)
        graph=OpticalOutput(network.cpu()).eval()
        file=log.run_dir/"street_centres.onnx"
        rgb=torch.zeros(4,3,SIDE,SIDE)
        torch.onnx.export(graph,rgb,str(file),opset_version=17,input_names=["rgb"],
                          output_names=["peaks","geometry"],do_constant_folding=True)
        import onnxruntime as ort
        with torch.inference_mode():
            reference=graph(rgb)
        session=ort.InferenceSession(str(file),providers=["CPUExecutionProvider"])
        actual=session.run(None,{"rgb":rgb.numpy()})
        # Equal-score plateaux may choose a different peak in fp32. Compare regression and the emitted maxima.
        np.testing.assert_allclose(reference[1].numpy(),actual[1],rtol=.002,atol=.002)
        np.testing.assert_allclose(reference[0].numpy().max(axis=(2,3)),actual[0].max(axis=(2,3)),rtol=.002,atol=.002)
        report=dict(version=1,run_id=log.run_id,labels=LABELS,side=SIDE,epoch=epoch,
                    architecture="MobileNetV3-Small centre heatmap and visible metric extent",
                    source_sha256=active["sha256"],calibration=active["calibration"],selection_labels=args.selection_labels,training=train_records,
                    validation=val_records,classes=metrics,sha256=hashlib.sha256(file.read_bytes()).hexdigest())
        write_json(log.run_dir/"evaluation.json",report)
        log.finish("completed")
        print(log.run_id,metrics,flush=True)
    except BaseException as exc:
        log.finish("failed",str(exc))
        raise


if __name__=="__main__":
    main()

