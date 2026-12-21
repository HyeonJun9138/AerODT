"""Compare calibrated camera visibility with detector output and collect hard RGB views."""
import argparse
import base64
from collections import Counter
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.optimize import linear_sum_assignment

from .wide_traffic_capture import capture_page,open_capture,targets

LENSES=("up","down","left","right","front","rear")
VISIBLE={"partial","visible"}


def strong_detection(row, thresholds):
    return (len(row)>14 and bool(row[14])) or row[2]>=thresholds[row[1]]


def match_detections(objects, detections, thresholds):
    """One-to-one association. Prefer same-class matches, then diagnose confusions."""
    if not objects or not detections:
        return {}
    truth=np.asarray([o["box"] for o in objects])
    boxes=np.asarray([o[3:7] for o in detections])
    overlap=np.maximum(0,np.minimum(truth[:,None,2:],boxes[None,:,2:])-
                       np.maximum(truth[:,None,:2],boxes[None,:,:2])).prod(2)
    volume=(truth[:,2:]-truth[:,:2]).prod(1)[:,None]+(boxes[:,2:]-boxes[:,:2]).prod(1)[None,:]-overlap
    iou=overlap/np.maximum(volume,1e-10)
    same=np.asarray([o["label"] for o in objects])[:,None]==np.asarray([d[1] for d in detections])
    strong=np.array([strong_detection(d,thresholds) for d in detections])[None,:]
    cost=np.where(iou>=.30, -iou-.92*(same&strong)-.35*same, 1e3)
    a,b=linear_sum_assignment(cost)
    return {objects[i]["id"]:(detections[j],float(iou[i,j])) for i,j in zip(a,b) if iou[i,j]>=.30}


def classify(visibility, target, matched, thresholds, side):
    if visibility["status"] not in VISIBLE:
        return visibility["status"]
    if target is None:
        return "unlabelled_fragment"
    width=side*(target["box"][2]-target["box"][0])
    height=side*(target["box"][3]-target["box"][1])
    if min(width,height)<2:
        return "below_pixel_floor"
    if target["label"] not in thresholds:
        return "outside_model_classes"
    if matched is None:
        return "visible_miss" if visibility["status"]=="visible" else "partial_miss"
    row,_=matched
    if row[1]!=target["label"]:
        return "wrong_class"
    if not strong_detection(row,thresholds):
        return "below_confidence"
    return "detected"


def audit(source,out,url,registry,maximum,*,training=False,reference=None):
    out.mkdir(parents=True,exist_ok=True)
    rows=[]
    with (source/"frames.jsonl").open(encoding="utf8") as stream:
        for line in stream:
            row=json.loads(line)
            if row.get("exposure") and row["phase"]=="flying":
                rows.append(row)
    if not rows:
        raise ValueError("The trace contains no synchronized exposure and detector packets")
    if maximum and len(rows)>maximum:
        indices=np.linspace(0,len(rows)-1,maximum,dtype=int)
        rows=[rows[i] for i in indices]
    report=json.loads(registry.read_bytes())
    thresholds=dict(zip(report["labels"],report["thresholds"]))
    reference_report=json.loads(reference.read_bytes()) if reference else None
    reference_cuts=dict(zip(reference_report["labels"],reference_report["thresholds"])) if reference_report else {}
    side=report["side"]
    if reference_report and reference_report["side"]!=side:
        raise ValueError("A controlled comparison requires the same camera input size")
    count=Counter()
    conditions=Counter()
    obstruction_counts=Counter()
    reference_counts=Counter()
    distances=Counter()
    kept=Counter()
    optics=reference_model=None
    with capture_page(url) as page,(out/"audit.jsonl").open("w",encoding="utf8") as events:
        open_capture(page,"day",side,live_models=True)
        for position,row in enumerate(rows):
            exposure=row["exposure"]
            atlas=source/"atlases"/f"{row['frame']:06}.jpg"
            original=Image.open(atlas).convert("RGB") if atlas.is_file() else None
            if original and original.size!=(2*side,3*side):
                raise ValueError(f"Unexpected recorded camera resolution in {atlas}")
            captured=[page.evaluate("x=>captureWideTraffic(x)",dict(state=exposure,lens=lens,audit=True))
                      for lens in range(len(LENSES))]
            raw=[base64.b64decode(result["rgb"]) for result in captured]
            if row.get("detections") is None or reference:
                from user_application.apps.web_dashboard.domains.camera_instances import WideTrafficDetector
                if original:
                    request=atlas.read_bytes()
                else:
                    image=Image.new("RGB",(2*side,3*side))
                    for lens,data in enumerate(raw):
                        image.paste(Image.open(io.BytesIO(data)),((lens%2)*side,(lens//2)*side))
                    buffer=io.BytesIO()
                    image.save(buffer,format="JPEG",quality=94)
                    request=buffer.getvalue()
                if row.get("detections") is None:
                    optics=optics or WideTrafficDetector(registry.parent)
                    row["detections"]=optics.detect(request)["rows"]
                if reference:
                    reference_model=reference_model or WideTrafficDetector(reference.parent)
                    reference_rows=reference_model.detect(request)["rows"]
            for lens,(lens_id,result,rgb) in enumerate(zip(LENSES,captured,raw)):
                visible=targets(base64.b64decode(result["truth"]),result["targets"],wide=True)
                truth={o["id"]:o for o in visible}
                detections=[d for d in row["detections"] if d[0]==lens]
                matches=match_detections(visible,detections,thresholds)
                previous=match_detections(visible,[d for d in reference_rows if d[0]==lens],reference_cuts) if reference else {}
                findings=[]
                for item in result["visibility"]:
                    matched=matches.get(item["id"])
                    target=truth.get(item["id"])
                    reason=classify(item,target,matched,thresholds,side)
                    count[(item["label"],lens_id,reason)]+=1
                    distance=item.get("range")
                    if distance is not None:
                        distance_band="under_15m" if distance<15 else "15_to_35m" if distance<35 else "35_to_60m" if distance<60 else "60m_plus"
                        distances[(item["label"],distance_band,reason)]+=1
                    previous_result=classify(item,target,previous.get(item["id"]),reference_cuts,side) if reference else None
                    if previous_result:
                        reference_counts[(item["label"],lens_id,previous_result)]+=1
                    altitude=exposure["altitude_m"]
                    band="under_6m" if altitude<6 else "6_to_9m" if altitude<9 else "9_to_15m" if altitude<15 else "15m_plus"
                    tilt=max(abs(exposure["pitch_deg"]),abs(exposure["roll_deg"]))
                    tilt_band="level" if tilt<6 else "moderate" if tilt<14 else "steep"
                    if item["status"]!="out_of_view":
                        conditions[(item["label"],lens_id,band,tilt_band,reason)]+=1
                    if item.get("obstructions") and item["status"] in ("occluded","partial"):
                        occluder=max(item["obstructions"],key=item["obstructions"].get)
                        obstruction_counts[(item["label"],occluder,item["status"])]+=1
                    findings.append({**item,"result":reason,
                        **({"reference_result":previous_result} if previous_result else {}),
                        **({"box":target["box"]} if target else {}),
                        **({"detection":{"label":matched[0][1],"confidence":matched[0][2],"iou":round(matched[1],3)}} if matched else {})})
                original_delta=None
                if original:
                    x,y=lens%2*side,lens//2*side
                    tile=original.crop((x,y,x+side,y+side))
                    replay=np.asarray(Image.open(io.BytesIO(rgb)),dtype=np.int16)
                    original_delta=round(float(np.abs(replay-np.asarray(tile,dtype=np.int16)).mean()),2)
                # A single difficult crop adds the whole frame and every visible
                # instance. It also retains image context and legitimate negatives.
                hard=[d for d in findings if d["result"] in
                      ("visible_miss","partial_miss","wrong_class","below_confidence","outside_model_classes")
                      and d["visible"]>=10 and d.get("range",1e9)<(106 if d["label"]==4 else 65)]
                training_split=row.get("training_split")
                if training and training_split=="train" and hard:
                    stem=out/f"train_trace_{row['frame']:07}_{lens}"
                    stem.with_suffix(".jpg").write_bytes(rgb)
                    stem.with_suffix(".json").write_text(json.dumps(dict(
                        split=training_split,lens=lens,pose={k:v for k,v in exposure.items() if k!="urban_actors"},
                        annotated_labels=[1,2,3,11,12,13,4,9,10,15],
                        targets=visible,hard_ids=[item["id"] for item in hard],source_frame=row["frame"],
                        source_sha256=report["sha256"],recorded_rgb_mae=original_delta),separators=(",",":")),encoding="utf8")
                    kept["images"]+=1
                    kept["hard_instances"]+=len(hard)
                record={"frame":row["frame"],"time_s":row["t"],"progress_m":row["p"],"lens":lens_id,
                        "altitude_m":exposure["altitude_m"],"pitch_deg":exposure["pitch_deg"],
                        "roll_deg":exposure["roll_deg"],"heading_deg":exposure["heading_deg"],
                        "source_atlas_sha256":hashlib.sha256(atlas.read_bytes()).hexdigest() if original else None,
                        "recorded_rgb_mae":original_delta,"findings":findings}
                events.write(json.dumps(record,separators=(",",":"))+"\n")
            if position%10==0:
                print(f"Audited {position+1}/{len(rows)} six-lens exposures",flush=True)
    report={"model_sha256":report["sha256"],"lens_input_pixels":side,"exposures":len(rows),"views":6*len(rows),
            "hard_training":dict(kept),"by_class_lens_result":[dict(label=k[0],lens=k[1],result=k[2],count=n)
                                                                 for k,n in sorted(count.items())],
            "by_capture_conditions":[dict(label=k[0],lens=k[1],altitude=k[2],tilt=k[3],result=k[4],count=n)
                                     for k,n in sorted(conditions.items())],
            "by_distance":[dict(label=k[0],range=k[1],result=k[2],count=n) for k,n in sorted(distances.items())],
            "by_occluder":[dict(label=k[0],obstruction=k[1],status=k[2],count=n) for k,n in sorted(obstruction_counts.items())]}
    if reference_report:
        report["reference"]={"model_sha256":reference_report["sha256"],
                             "by_class_lens_result":[dict(label=k[0],lens=k[1],result=k[2],count=n) for k,n in sorted(reference_counts.items())]}
    (out/"audit_report.json").write_text(json.dumps(report,indent=2)+"\n",encoding="utf8")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("registry",type=Path)
    parser.add_argument("--url",default="http://127.0.0.1:19093")
    parser.add_argument("--max-exposures",type=int,default=45)
    parser.add_argument("--mine-training",action="store_true",help="Accept only trace rows explicitly tagged with the training split.")
    parser.add_argument("--reference",type=Path,help="Evaluate another detector on the same RGB without changing the visibility ground truth.")
    args=parser.parse_args()
    audit(args.trace,args.output,args.url,args.registry,args.max_exposures,training=args.mine_training,reference=args.reference)

