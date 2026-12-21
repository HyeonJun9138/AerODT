"""Fit native bird patches from the same photographic campus, retaining independent test neighbourhoods."""
import argparse
import gzip
import hashlib
import json
import math
import random
from urllib.parse import urlsplit

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

from intelligence.training.drone_urban.bird_detail_training import fit_native, validation_population
from intelligence.training.drone_urban.campus_capture import unpack_truth, verify_dataset
from .__main__ import ROOT, RunLogger, write_json
from .campus import capture_origin
from .street_instances import dataset_path

SETUP="""async()=>{const {BirdDetailSampler}=await import('/visualization/bird_detail.js');
const sampler=new BirdDetailSampler(),canvas=document.createElement('canvas');
canvas.width=canvas.height=4096;const ctx=canvas.getContext('2d',{willReadFrequently:true});
window.nativePatches=async()=>{const blob=await fetch('/__street_detail/photo.jpg',{cache:'no-store'}).then(r=>r.blob());
const image=await createImageBitmap(blob);if(image.width!==4096||image.height!==4096)throw Error('Wrong sensor resolution');
ctx.drawImage(image,0,0);image.close();return [0,1,2,3].map(c=>sampler.candidates(canvas,(c%2)*2048,Math.floor(c/2)*2048,2048,2));};}"""


def measured(packed, cam, candidates):
    depth,kinds,ids=packed
    side=depth.shape[0]//2;y,x=divmod(cam,2)
    lens=np.s_[y*side:(y+1)*side,x*side:(x+1)*side]
    mask,identities,ranges=kinds[lens],ids[lens],depth[lens]
    visible=(mask==3)&(identities>0)&(ranges>0)&(ranges<4094)
    yy,xx=np.nonzero(visible)
    birds=[]
    for idx in np.unique(identities[yy,xx]):
        match=visible&(identities==idx)
        birds.append(dict(id=int(idx),area=float(match.sum()*(2048/side)**2),
                          range=float(np.median(np.expm1(ranges[match].astype(float)*math.log(129)/4094)))))
    for c in candidates:
        cx=c["u"]*side-.5;cy=c["v"]*side-.5
        ds=(xx-cx)**2+(yy-cy)**2
        radius=.5+min(12,c["side"]*.19)*side/2048
        at=int(np.argmin(ds)) if ds.size else None
        c["id"]=int(identities[yy[at],xx[at]]) if at is not None and ds[at]<=radius**2 else 0
    return birds


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--train",nargs="+",required=True);p.add_argument("--held-out",nargs="+",required=True)
    p.add_argument("--base-url");p.add_argument("--background",help="Add native train and held-out frames from an ordinary traffic capture")
    args=p.parse_args()
    work=ROOT/"data/workspace";log=RunLogger(work,"drone_campus_native_bird_training",vars(args))
    print(log.run_id,flush=True);rows=[];sources=[];rng=random.Random(346111)
    try:
        active=json.loads((work/"models/drone_urban/campus_active.json").read_bytes())
        with capture_origin(args.base_url) as url,sync_playwright() as pw, gzip.open(log.run_dir/"native_patches.jsonl.gz","wt",encoding="utf8") as stream:
            browser=pw.chromium.launch(channel="msedge",args=["--enable-webgl","--ignore-gpu-blocklist"])
            page=browser.new_page()
            current=[None]
            def serve(route):
                if urlsplit(route.request.url).path.endswith("photo.jpg") and current[0]:
                    route.fulfill(path=str(current[0]),content_type="image/jpeg",headers={"Cache-Control":"no-store"})
                else:
                    route.fulfill(content_type="text/html",body="<meta charset=utf-8>")
            page.route("**/__street_detail/**",serve)
            page.goto(url+"/__street_detail/");page.evaluate(SETUP)
            sets=[(name,{"train"}) for name in args.train]+[(name,{"val","test"}) for name in args.held_out]
            if args.background:
                sets.append((args.background,{"train","val","test"}))
            for name,splits in sets:
                folder=dataset_path(work,name)
                records=json.loads((folder/"frames.json").read_bytes())
                sha=verify_dataset(folder,records)
                definition=json.loads((folder/"campus_capture.json").read_bytes())
                if definition["calibration"]!=active["calibration"]:
                    raise ValueError("Different native lens calibration")
                chosen=[row for row in records if row["split"] in splits and row["native"]]
                for row in chosen:
                    stem=folder/"frames"/row["stem"];current[0]=stem.with_suffix(".native.jpg")
                    lenses=page.evaluate("()=>window.nativePatches()")
                    with Image.open(stem.with_suffix(".png")) as pic:
                        packed=unpack_truth(pic.convert("RGB"))
                    for cam,candidates in enumerate(lenses):
                        truth=measured(packed,cam,candidates)
                        if row["split"]=="train":
                            candidates=[c for c in candidates if c["id"] or rng.random()<.24]
                        item=dict(split=row["split"],layout=name+"/"+row["block"],lens=cam,time_s=row["pose"]["time_s"],
                                  pose=row["pose"],condition=row["condition"],truth=truth,candidates=candidates)
                        rows.append(item);stream.write(json.dumps(item,separators=(",",":"))+"\n")
                sources.append(dict(dataset=name,sha256=sha,exposures=len(chosen),splits=sorted(splits)))
                log.log("capture","Native optical patch proposals",data=sources[-1]);print(name,len(chosen),flush=True)
            browser.close()
        model,report=fit_native(rows,precision_floor=.85,deeper=True)
        model.update(sampling=2,version=1)
        raw=json.dumps(model,separators=(",",":")).encode()
        (log.run_dir/"campus_bird_model.json").write_bytes(raw)
        report.update(sources=sources,validation_population=validation_population(rows),source_sha256=active["sha256"],
                      sha256=hashlib.sha256(raw).hexdigest(),rig=active["calibration"])
        write_json(log.run_dir/"evaluation.json",report)
        print(log.run_id,json.dumps({"validation":report["validation"],"test":report["test"]}),flush=True)
        log.finish("completed")
    except BaseException as exc:
        log.finish("failed",str(exc))
        raise


if __name__=="__main__":
    main()

