"""Compare complete four-lens receiver tracks on reserved validation blocks before activation."""
import argparse
import hashlib
import json

import numpy as np

from intelligence.training.drone_urban.campus_capture import CLASSES
from user_application.apps.web_dashboard.domains.camera_instances import MODEL_SHA256
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
from .__main__ import ROOT, RunLogger, lock, write_json


def metrics(reports, label):
    rows=[r["classes"][CLASSES[label]] for r in reports]
    n,p,m,d=(sum(row[k] for row in rows) for k in ("truth","predicted","matched","duplicates"))
    distances=[match[3] for report in reports for sample in report["samples"]
               for match in sample["matches"] if match[2]==label]
    return dict(truth=n,predicted=p,matched=m,duplicates=d,precision=m/max(1,p),
                recall=m/max(1,n),f1=2*m/max(1,n+p),duplicate_rate=d/max(1,p),
                median_m=float(np.median(distances)) if distances else None)


def assess(old, new, label):
    base,candidate=metrics(old,label),metrics(new,label)
    adequate=candidate["truth"]>=24 and candidate["matched"]>=12
    gain=candidate["matched"]-base["matched"]>=max(3,.03*candidate["truth"]) and candidate["f1"]>=base["f1"]+.025
    clean=candidate["precision"]>=.80 and candidate["duplicate_rate"]<=max(.05,base["duplicate_rate"]+.01)
    located=candidate["median_m"] is not None and candidate["median_m"]<=1
    paired=[(metrics([a],label),metrics([b],label)) for a,b in zip(old,new)]
    consistent=all(a["truth"]<8 or b["f1"]>=a["f1"]-.04 for a,b in paired)
    checks=dict(support=adequate,gain=gain,precision_and_duplicates=clean,centre=located,across_collections=consistent)
    return dict(baseline=base,candidate=candidate,checks=checks,qualified=all(checks.values()))


def qualify(lab, candidate, labels, pairs, publish):
    def completed(run,name):
        folder=lab.directory(run)
        if json.loads((folder/"manifest.json").read_bytes())["status"]!="completed":
            raise ValueError("Expected a completed evaluation")
        return json.loads((folder/name).read_bytes())
    if len(pairs)<2:
        raise ValueError("Independent near and mixed-distance validations are required")
    active=lab.read("campus_active.json")
    previous=lab.read("campus_street_instances.json")
    model=completed(candidate,"evaluation.json")
    if (model["source_sha256"]!=active["sha256"] or model["calibration"]!=active["calibration"] or
        hashlib.sha256((lab.directory(candidate)/"street_centres.onnx").read_bytes()).hexdigest()!=model["sha256"]):
        raise ValueError("Model or source calibration changed after training")
    if not set(labels)<=set(model["labels"]):
        raise ValueError("The selected categories need optical training")
    if model.get("geometry_sha256") and hashlib.sha256((lab.directory(candidate)/"street_geometry.json").read_bytes()).hexdigest()!=model["geometry_sha256"]:
        raise ValueError("Street geometry is different from the calibrated model")
    old,new=[],[]
    fields=("dataset","sha256","model","split","selection","blocks","exposures","lamp_model","road_user_model",
            "instance_model","instance_source","native_only","camera_gap_s","bus_proposal_model","body_centre_estimator")
    for a,b in pairs:
        base,trial=completed(a,"objects.json"),completed(b,"objects.json")
        if (any(base.get(k)!=trial.get(k) for k in fields) or base["split"]!="val" or
            base["instance_model"]!=MODEL_SHA256 or trial["model"]!=active["sha256"] or
            base.get("without_appearance",False)!=trial.get("without_appearance",False) or
            base.get("street_model")!=(previous or {}).get("run_id") or trial.get("street_model")!=candidate or
            not set(labels)<=set(trial.get("street_labels") or [])):
            raise ValueError("Receiver validation pair differs in source, model, optics or selection")
        old.append(base)
        new.append(trial)
    if len({row["sha256"] for row in new})!=len(new):
        raise ValueError("Repeated validation data")
    grades={str(k):assess(old,new,k) for k in labels}
    registered=False
    if publish:
        if not all(g["qualified"] for g in grades.values()):
            raise ValueError("Some selected categories did not pass observation, precision, centre or consistency checks")
        if not set((previous or {}).get("labels",[]))<=set(labels):
            raise ValueError("Validate the currently active categories when replacing a model")
        if any(set(row["street_labels"])!=set(labels) for row in new):
            raise ValueError("Validate the exact receiver class set before publication")
        with lock(lab.registry/"campus.lock"):
            if lab.read("campus_street_instances.json")!=previous or lab.read("campus_active.json")!=active:
                raise ValueError("Active model changed during validation")
            write_json(lab.registry/"campus_street_instances.json",dict(run_id=candidate,sha256=model["sha256"],
                        labels=sorted(labels),source_sha256=active["sha256"],geometry_sha256=model.get("geometry_sha256"),pairs=pairs))
        registered=True
    return dict(run_id=candidate,labels=labels,registered=registered,pairs=pairs,classes=grades)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate",required=True)
    parser.add_argument("--labels",nargs="+",type=int,required=True,choices=(1,2,3,9,11,12))
    parser.add_argument("--pair",nargs=2,action="append",required=True,metavar=("BASE","CANDIDATE"))
    parser.add_argument("--publish",action="store_true")
    args=parser.parse_args()
    work=ROOT/"data/workspace"
    log=RunLogger(work,"drone_street_instance_qualification",vars(args))
    try:
        report=qualify(UrbanPerception(work),args.candidate,args.labels,args.pair,args.publish)
        write_json(log.run_dir/"qualification.json",report)
        log.finish("completed")
        print(log.run_id,json.dumps(report["classes"]),flush=True)
    except BaseException as exc:
        log.finish("failed",str(exc))
        raise


if __name__=="__main__":
    main()

