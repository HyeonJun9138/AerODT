"""Learn to distinguish native bird crops from the loose whole-lens detector's false positives."""
import argparse
import hashlib
import json

import cv2
import numpy as np
import torch
from torch.nn import functional as F

from intelligence.training.drone_urban.bird_heatmap import BirdHeatmap,BirdPatchClassifier
from intelligence.training.drone_urban.native_bird_inference import PATCH,FLOOR,MAX_PEAKS,patch_at,candidate_peaks,refine_rows
from intelligence.training.drone_urban.campus_capture import verify_dataset
from .__main__ import ROOT,RunLogger,write_json
from .campus_bird_heatmap import bird_truth,count_matches,inputs
from .street_instances import dataset_path

@torch.inference_mode()
def collect(split,sources,proposal,report,work,device,rng):
    images,coordinates,targets,lenses=[],[],[],[]
    for src in sources:
        if split not in src["splits"]:continue
        folder=dataset_path(work,src["dataset"])
        frames=json.loads((folder/"frames.json").read_bytes())
        if verify_dataset(folder,frames)!=src["sha256"]:raise ValueError("Bird proposal capture checksum changed")
        for frame in frames:
            if frame["split"]!=split or not frame["native"]:continue
            stem=folder/"frames"/frame["stem"]
            atlas=cv2.imread(str(stem.with_suffix(".native.jpg")))
            if atlas is None or atlas.shape!=(4096,4096,3):raise ValueError("Original RGB lenses required")
            tiles=[atlas[y*2048:(y+1)*2048,x*2048:(x+1)*2048] for y in range(2) for x in range(2)]
            side=report["input_side"]
            reduced=[cv2.cvtColor(cv2.resize(tile,(side,side),interpolation=cv2.INTER_AREA),cv2.COLOR_BGR2RGB) for tile in tiles]
            output=proposal(inputs(reduced,device))
            probs=output[:,0].sigmoid().cpu().numpy();ranges=output[:,1].cpu().numpy()
            peaks=[candidate_peaks(p,r,report["threshold"]) for p,r in zip(probs,ranges)]
            labels,_=bird_truth(stem,frame)
            for cam,(tile,rows) in enumerate(zip(tiles,peaks)):
                truth=labels[cam]
                begin=len(images)
                for u,v,q,d in rows:
                    dist,idx=min(((np.linalg.norm(pts-[u,v],axis=1).min()*2048,i) for i,(pts,_) in enumerate(truth)),default=(np.inf,0))
                    if split=="train" and dist>8 and (dist<16 or (q<.4 and rng.random()<.75)):continue
                    radial=truth[idx][1] if dist<=8 else 0
                    images.append(patch_at(tile,u,v));coordinates.append((q,np.log(max(.1,d))))
                    targets.append((float(radial>0),np.log(radial/d) if radial>0 else 0))
                if split=="train":
                    # Train on partly off-centre birds as well as the strongest peaks.
                    for pts,radial in truth:
                        for _ in range(2):
                            u,v=pts[rng.integers(len(pts))]+rng.uniform(-4,4,2)/2048
                            d=radial*np.exp(rng.normal(0,.35))
                            images.append(patch_at(tile,u,v));coordinates.append((rng.uniform(FLOOR,.8),np.log(d)))
                            targets.append((1.,np.log(radial/d)))
                else:lenses.append((begin,len(images),rows,truth))
    return np.asarray(images,np.uint8),np.asarray(coordinates,np.float32),np.asarray(targets,np.float32),lenses


@torch.inference_mode()
def score(net,data,device,prior,cuts):
    images,coordinates,_,lenses=data
    net.eval()
    output=np.concatenate([net(inputs(images[i:i+128],device),torch.as_tensor(coordinates[i:i+128],device=device)).cpu().numpy()
                           for i in range(0,len(images),128)]) if len(images) else np.empty((0,2))
    results={}
    for cut in cuts:
        total=np.zeros(3,int);errors=[]
        for start,end,peaks,truth in lenses:
            tp,fp,fn,d=count_matches(refine_rows(peaks,output[start:end],prior,cut),truth)
            total += [tp,fp,fn];errors.extend(d)
        tp,fp,fn=map(int,total)
        results[cut]=dict(tp=tp,fp=fp,fn=fn,precision=tp/max(1,tp+fp),recall=tp/max(1,tp+fn),
                          f1=2*tp/max(1,2*tp+fp+fn),range_mae_m=float(np.mean(errors)) if errors else None)
    return results


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--proposal",required=True)
    parser.add_argument("--extra-training",nargs="+",help="Add original RGB and native pixel labels from new training blocks")
    parser.add_argument("--epochs",type=int,default=15)
    args=parser.parse_args()
    if args.epochs<1:parser.error("At least one epoch is required")
    work=ROOT/"data/workspace"
    from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
    folder=UrbanPerception(work).directory(args.proposal)
    report=json.loads((folder/"evaluation.json").read_bytes())
    if (json.loads((folder/"manifest.json").read_bytes())["status"]!="completed" or
            hashlib.sha256((folder/"bird_heatmap.onnx").read_bytes()).hexdigest()!=report["graph"]["sha256"]):
        raise ValueError("Expected a completed and verified proposal generator")
    log=RunLogger(work,"drone_native_bird_patch_classifier",vars(args));print(log.run_id,flush=True)
    try:
        torch.manual_seed(24152);torch.set_num_threads(4)
        rng=np.random.default_rng(24152);device=torch.device("cuda" if torch.cuda.is_available() else "cpu")
        base=BirdHeatmap().to(device).eval()
        base.load_state_dict(torch.load(folder/"bird_heatmap.pt",map_location=device,weights_only=True))
        sources=list(report["sources"])
        for ds in args.extra_training or []:
            directory=dataset_path(work,ds)
            if any(src["dataset"]==ds for src in sources):raise ValueError("Duplicate bird crop dataset")
            if json.loads((directory/"campus_capture.json").read_bytes())["calibration"]!=report["rig"]:
                raise ValueError("Additional training lens calibration differs")
            frames=json.loads((directory/"frames.json").read_bytes())
            chosen=[r for r in frames if r["split"]=="train" and r["native"]]
            if not chosen or any(not r.get("native_bird_labels") for r in chosen):
                raise ValueError("Additional training requires native bird labels")
            blocks=sorted({r["block"] for r in chosen})
            if any(not b.startswith("train_") for b in blocks):raise ValueError("Expected training neighbourhoods")
            sources.append(dict(dataset=ds,splits=["train"],blocks=blocks,exposures=len(chosen),
                                sha256=verify_dataset(directory,frames)))
        training=collect("train",sources,base,report,work,device,rng)
        validation=collect("val",sources,base,report,work,device,rng)
        images,coords,target,_=training;positive=target[:,0]>0
        pos,neg=np.flatnonzero(positive),np.flatnonzero(~positive)
        if not len(pos) or not len(neg):raise ValueError("Both true birds and false proposals required")
        net=BirdPatchClassifier().to(device)
        optimizer=torch.optim.AdamW(net.parameters(),lr=.00045)
        schedule=torch.optim.lr_scheduler.CosineAnnealingLR(optimizer,args.epochs,eta_min=.00004)
        best=None;file=log.run_dir/"bird_patch.pt"
        for epoch in range(1,args.epochs+1):
            net.train()
            for _ in range(45):
                idx=np.r_[rng.choice(pos,16),rng.choice(neg,48)]
                rgb=inputs(images[idx],device)
                rgb=torch.rot90(rgb,int(rng.integers(4)),(-2,-1))
                if rng.random()<.5:rgb=rgb.flip((-1,))
                coords_batch=torch.as_tensor(coords[idx],device=device)
                y=torch.as_tensor(target[idx],device=device)
                logits,residual=net(rgb,coords_batch).unbind(dim=1)
                loss=F.binary_cross_entropy_with_logits(logits,y[:,0])+.3*F.smooth_l1_loss(residual[:16],y[:16,1])
                optimizer.zero_grad(set_to_none=True);loss.backward();optimizer.step()
            schedule.step()
            metrics=score(net,validation,device,report["threshold"],(.50,.65,.75,.85,.90,.94,.97,.985,.995))
            for cut,m in metrics.items():
                rank=(m["precision"]>=.85,m["f1"],m["precision"])
                if best is None or rank>best[0]:
                    best=(rank,epoch,cut,m);torch.save(net.state_dict(),file)
            log.log("epoch","Original RGB patches on all validation lens proposals",data=dict(epoch=epoch,best=best[3]))
            print(epoch,best[1:],flush=True)
        net.load_state_dict(torch.load(file,map_location=device,weights_only=True))
        test=collect("test",sources,base,report,work,device,rng)
        _,epoch,cut,val=best
        result=score(net,test,device,report["threshold"],[cut])[cut]
        graph=log.run_dir/"bird_patch.onnx"
        net.cpu().eval()
        examples=(inputs(images[:4],"cpu"),torch.from_numpy(coords[:4]))
        with torch.inference_mode():
            expected=net(*examples).numpy()
            torch.onnx.export(net,examples,str(graph),opset_version=17,input_names=["rgb","proposal"],
                              output_names=["bird_logit_log_range_ratio"],dynamic_axes={k:{0:"patches"} for k in ("rgb","proposal","bird_logit_log_range_ratio")})
        import onnxruntime as ort
        opts=ort.SessionOptions();opts.intra_op_num_threads=2
        session=ort.InferenceSession(str(graph),opts,providers=["CPUExecutionProvider"])
        actual=session.run(None,{"rgb":examples[0].numpy(),"proposal":examples[1].numpy()})[0]
        np.testing.assert_allclose(actual,expected,rtol=.002,atol=.002)
        write_json(log.run_dir/"evaluation.json",dict(proposal_run=args.proposal,proposal_sha256=report["graph"]["sha256"],
            rig=report["rig"],sources=sources,patch=PATCH,proposal_floor=FLOOR,max_peaks=MAX_PEAKS,
            training_positive=len(pos),training_negative=len(neg),validation_lenses=len(validation[3]),test_lenses=len(test[3]),
            epoch=epoch,threshold=cut,validation=val,test=result,sha256=hashlib.sha256(graph.read_bytes()).hexdigest()))
        log.finish("completed");print(result,flush=True)
    except BaseException as exc:
        log.finish("failed",str(exc));raise


if __name__=="__main__":
    main()

