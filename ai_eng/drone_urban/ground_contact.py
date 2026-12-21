"""Fit the ground-plane distance correction and foreground confidence on optical instances."""

import math
from collections import Counter

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F


def matched(row):
    return row["hits"] >= .5*row["n"] and len(row["samples"]) >= 4


def score(model, row):
    f=np.clip((np.array(row["features"])-model["center"])/model["scale"],-4,4)
    hidden=np.tanh(np.asarray(model["hidden"])@f+model["hidden_bias"])
    flag,shift=np.asarray(model["output"])@hidden+model["output_bias"]
    return 1/(1+math.exp(-float(flag))),.62*math.tanh(float(shift))


def train_class(rows, seed):
    if len(rows)<16:
        return None
    torch.manual_seed(seed)
    x=np.array([r["features"] for r in rows],dtype=np.float32)
    center=np.median(x,axis=0)
    scale=np.maximum(np.percentile(x,80,axis=0)-np.percentile(x,20,axis=0),.08).astype(np.float32)
    inputs=torch.tensor(np.clip((x-center)/scale,-4,4),dtype=torch.float32)
    truth=torch.tensor([matched(r) for r in rows])
    if truth.sum()<8 or (~truth).sum()<8:
        return None
    target=[]
    for r,valid in zip(rows,truth):
        samples=np.asarray(r["samples"])
        ratio=np.median(samples[:,1]/samples[:,0])/r["nominal"] if valid else 1.
        target.append(np.log(np.clip(ratio,.54,1.86)))
    delta=torch.tensor(target,dtype=torch.float32)
    per_scene=Counter(r["scene"] for r in rows)
    weights=torch.tensor([1/math.sqrt(per_scene[r["scene"]]) for r in rows])
    positive=(weights.sum()/weights[truth].sum()-1).clamp(1,4)
    net=nn.Sequential(nn.Linear(inputs.shape[1],18),nn.Tanh(),nn.Linear(18,2))
    opt=torch.optim.AdamW(net.parameters(),lr=.007,weight_decay=.02)
    for _ in range(260):
        raw=net(inputs)
        foreground=F.binary_cross_entropy_with_logits(raw[:,0],truth.float(),weight=weights,pos_weight=positive)
        error=F.smooth_l1_loss(.62*raw[truth,1].tanh(),delta[truth],beta=.07,reduction="none")
        loss=foreground+.95*(weights[truth]*error).sum()/weights[truth].sum()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
    def values(array):
        return array.detach().tolist()
    return dict(center=center.tolist(),scale=scale.tolist(),hidden=values(net[0].weight),hidden_bias=values(net[0].bias),
                output=values(net[-1].weight),output_bias=values(net[-1].bias))


def evaluate(rows, model, threshold, fraction, interval=None):
    errors=[];prior=[];before=[];all_errors=[];cover=[]
    regions=0;pixels=0;correct=0;scenes=set();radial=[]
    for r in rows:
        if r["probability"]<threshold or r["nominal"]>14:
            continue
        distance=r["nominal"]*math.exp(fraction*r["correction"])
        if distance>14:
            continue
        regions+=1;pixels+=r["n"];correct+=r["hits"]
        if not matched(r):
            continue
        vals=np.asarray(r["samples"])
        inferred=vals[:,0]*distance
        err=np.abs(inferred-vals[:,1])
        errors.append(float(np.mean(err)));all_errors.extend(err.tolist())
        before.append(np.mean(abs(vals[:,2]-vals[:,1])))
        prior.append(np.mean(abs(vals[:,0]*r["nominal"]-vals[:,1])))
        radial.append(float(np.median(inferred)));scenes.add(r["scene"])
        if interval is not None:
            cover.append(float(np.mean(err<=interval*(.35+.1*inferred))))
    return dict(candidates=len(rows),accepted=regions,matched=len(errors),exposures=len(scenes),
                instance_precision=len(errors)/max(1,regions),pixel_precision=correct/max(1,pixels),
                mae_m=float(np.mean(errors)) if errors else None,p90_m=float(np.quantile(all_errors,.9)) if errors else None,
                upstream_mae_m=float(np.mean(before)) if errors else None,geometric_mae_m=float(np.mean(prior)) if errors else None,
                median_range_m=float(np.median(radial)) if errors else None,coverage=float(np.mean(cover)) if cover else None)


def prepare(rows, model):
    return [{**r,"probability":p,"correction":c} for r in rows for p,c in [score(model,r)]]


def retains_validation(previous, candidate):
    if not candidate:
        return False
    new=candidate["validation"]
    return (new["exposures"]>=.90*previous["exposures"] and new["mae_m"]<=previous["mae_m"]+.10
            and new["instance_precision"]>=previous["instance_precision"]-.03)


def select(rows,model):
    samples=prepare(rows,model)
    results=[]
    for threshold in (.45,.55,.65,.75,.83,.90,.95):
        for fraction in (0.,.5,1.):
            result=evaluate(samples,model,threshold,fraction)
            if (result["exposures"]>=6 and result["instance_precision"]>=.85 and result["pixel_precision"]>=.72
                    and result["mae_m"]<=.6 and result["p90_m"]<=1.1
                    and result["mae_m"]<.8*result["upstream_mae_m"]):
                results.append((result["matched"],-result["mae_m"],threshold,fraction,result))
    if not results:
        return None
    _,_,threshold,fraction,metrics=max(results,key=lambda r:r[:2])
    return dict(threshold=threshold,fraction=fraction,validation=metrics)


def calibrate(rows,model,selected):
    # Use one score for an exposure even if the same subject appears in two lenses.
    per_exposure={}
    for r in prepare(rows,model):
        if not matched(r) or r["probability"]<selected["threshold"] or r["nominal"]>14:
            continue
        distance=r["nominal"]*math.exp(selected["fraction"]*r["correction"])
        if distance>14:
            continue
        samples=np.asarray(r["samples"])
        inferred=samples[:,0]*distance
        residual=np.abs(inferred-samples[:,1])/(.35+.1*inferred)
        per_exposure.setdefault(r["scene"],[]).extend(residual.tolist())
    if len(per_exposure)<8:
        return None
    ordered=sorted(float(np.quantile(v,.90)) for v in per_exposure.values())
    factor=ordered[min(len(ordered)-1,math.ceil(.9*(len(ordered)+1))-1)]
    return dict(factor=factor,exposures=len(ordered))
