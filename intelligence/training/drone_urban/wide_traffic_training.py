"""Train and evaluate a six-lens RGB instance detector on geographically held-out traffic."""
import argparse
import hashlib
import json
import math
from pathlib import Path

import cv2
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from .street_instances import StreetCentres

LABELS=(1,2,3,11,12,13)
STREET_LABELS=(*LABELS,4,9,10,15)
LABEL_WEIGHTS={3:1.65,4:.85,9:1.35,10:1.5,11:1.5,12:1.25,13:.85,15:1.5}
SIDE,STRIDE=384,4
GRID=SIDE//STRIDE
BEARINGS=(0,0,-math.pi/2,math.pi/2,0,math.pi)
VEHICLES=(2,11,12)


def load(folder, split, vehicle_axes=False, parked_only=False, *, files=None, range_limits_m=None):
    rows=[]
    limits={label:106 if label==4 else 64 for label in LABELS}
    limits.update(range_limits_m or {})
    for path in files if files is not None else sorted(folder.glob(split+"_*.json")):
        meta=json.loads(path.read_bytes())
        annotated=meta.get("annotated_labels",STREET_LABELS[:6])
        supervised=np.asarray([label in annotated for label in LABELS],bool)
        rgb=cv2.cvtColor(cv2.resize(cv2.imread(str(path.with_suffix(".jpg"))),(SIDE,SIDE),
                                    interpolation=cv2.INTER_AREA),cv2.COLOR_BGR2RGB)
        heat=np.zeros((len(LABELS),GRID,GRID),np.uint8)
        indices=[];values=[];classes=[];boxes=[]
        for obj in meta["targets"]:
            if parked_only and not obj.get("parked"):continue
            if obj["label"] not in LABELS or obj["range"]>limits[obj["label"]]:continue
            if not obj.get("projection_valid",True):continue
            l,t,r,b=obj["box"];w,h=r-l,b-t
            if min(w,h)*SIDE<1.6 or obj["pixels"]<6:continue
            u,v=(l+r)/2,(t+b)/2
            ix,iy=int(u*GRID),int(v*GRID)
            label=LABELS.index(obj["label"])
            radius=max(0,min(5,int(min(w,h)*GRID*.24)))
            x1,x2=max(0,ix-radius),min(GRID,ix+radius+1)
            y1,y2=max(0,iy-radius),min(GRID,iy+radius+1)
            ys,xs=np.ogrid[y1:y2,x1:x2]
            peak=(255*np.exp(-((ys-iy)**2+(xs-ix)**2)/(2*max(.5,(2*radius+1)/6)**2))).astype(np.uint8)
            patch=heat[label,y1:y2,x1:x2];np.maximum(patch,peak,out=patch)
            direction=obj["heading"]-BEARINGS[meta["lens"]]
            indices.append(iy*GRID+ix);classes.append(label);boxes.append(obj["box"])
            dx,dy=np.clip((np.asarray(obj["uv"])-[u,v])/[w,h],-1.3,1.3)
            target=[u*GRID-ix,v*GRID-iy,math.log(w*32),math.log(h*32),dx,dy,
                    math.log(obj["range"]*max(w,h)),math.sin(direction),math.cos(direction),
                    min(1,obj["pixels"]/(448**2*w*h))]
            if vehicle_axes:
                target.extend((math.sin(2*direction),math.cos(2*direction)))
            values.append(target)
        rows.append((rgb,heat,np.asarray(indices,int),np.asarray(values,np.float32).reshape(-1,12 if vehicle_axes else 10),
                     np.asarray(classes,int),np.asarray(boxes).reshape(-1,4),supervised))
    return rows


def loss_batch(net,rows,indices,rng,device,*,hard_negative_weight=0,positive_weights=None):
    rgbs=[];heats=[];coords=[];locations=[];labels=[];supervision=[];sample_weights=[]
    for j,index in enumerate(indices):
        rgb,heat,ids,reg,cls,_,supervised=rows[index]
        if rng.random()<.5:
            rgb=rgb[:,::-1];heat=heat[:,:,::-1]
            reg=reg.copy();reg[:,0]=1-reg[:,0];reg[:,4]*=-1;reg[:,7]*=-1
            if reg.shape[1]>10:
                reg[:,10]*=-1
            ids=(ids//GRID)*GRID+GRID-1-ids%GRID
        rgbs.append(rgb);heats.append(heat);coords.append(reg);locations.append(ids+j*GRID**2);labels.append(cls)
        supervision.append(supervised)
        if positive_weights is not None:
            sample_weights.append(positive_weights[index])
    rgb=torch.from_numpy(np.stack(rgbs)).to(device).permute(0,3,1,2)/255
    rgb=(rgb*torch.empty((len(indices),3,1,1),device=device).uniform_(.82,1.17)+
         torch.empty((len(indices),1,1,1),device=device).uniform_(-.045,.055)).clamp_(0,1)
    heat=torch.from_numpy(np.stack(heats)).to(device)/255
    with torch.autocast(device_type=device.type,enabled=device.type=="cuda",dtype=torch.float16):
        logits,geo=net(rgb)
    prob=logits.float().sigmoid().clamp(1e-5,1-1e-5)
    pos=heat.eq(1);balance=prob.new_tensor([LABEL_WEIGHTS.get(label,1.) for label in LABELS])[None,:,None,None]
    annotated=torch.from_numpy(np.stack(supervision)).to(device)[:,:,None,None]
    centre_weight=1
    target_weight=None
    if sample_weights and any(len(cells) for cells in locations):
        target_weight=torch.from_numpy(np.concatenate(sample_weights)).to(device)
        centre_weight=torch.ones((len(rgbs),1,GRID,GRID),device=device)
        cells=torch.as_tensor(np.concatenate(locations),dtype=torch.long,device=device)
        centre_weight.flatten().scatter_reduce_(0,cells,target_weight,reduce="amax")
    focal=-((prob.log()*(1-prob).square()*pos*centre_weight+torch.log1p(-prob)*prob.square()*(1-heat).pow(4)*~pos)
            *balance*annotated).sum()/pos.sum().clamp(min=1)
    if hard_negative_weight:
        # Learn from distinct high-scoring false peaks in labelled background.
        peaks=prob.eq(F.max_pool2d(prob,3,stride=1,padding=1))
        background=annotated & heat.lt(.01) & peaks
        hardest=prob.masked_fill(~background,0).flatten(2).topk(12,dim=2).values
        focal-=hard_negative_weight*torch.log1p(-hardest).mean()
    if not any(len(i) for i in locations):return focal
    actual=geo.float().permute(0,2,3,1).reshape(-1,geo.shape[1])[np.concatenate(locations)]
    truth=torch.from_numpy(np.concatenate(coords)).to(device)
    classes=torch.from_numpy(np.concatenate(labels)).to(device)
    reg=F.smooth_l1_loss(actual,truth,reduction="none",beta=.12)
    label_ids=torch.tensor(LABELS,device=device)[classes]
    vehicle=(label_ids==2)|(label_ids==11)|(label_ids==12)
    reg[:,7:9]*=vehicle[:,None]
    weights=[1.,1.,1.5,1.5,2.,2.,3.,.65,.65,.15]
    if geo.shape[1]>10:
        # Pixels on a cropped bumper or a distant roof are weak nose evidence.
        # They still contribute to centre/range and to the unsigned body axis.
        pixels=(truth[:,2:4].exp()/32).prod(1)*SIDE**2*truth[:,9]
        legible=(pixels/200).sqrt().clamp(.35,1.)
        reg[:,7:9]*=(vehicle*legible*torch.where(label_ids==12,1.55,1.12))[:,None]
        reg[:,10:12]*=(vehicle*(.55+.45*legible))[:,None]
        weights.extend((.46,.46))
    regression=(reg*reg.new_tensor(weights)).sum(1)
    if target_weight is not None:
        return focal+(regression*target_weight).sum()/target_weight.sum()
    return focal+regression.mean()


class Peaks(nn.Module):
    def __init__(self,net):
        super().__init__();self.net=net

    def forward(self,tiles):
        logits,geometry=self.net(tiles.permute(0,3,1,2).float()/255)
        heat=logits.sigmoid()
        heat=heat*(heat==F.max_pool2d(heat,3,1,1))
        scores,ids=heat.flatten(1).topk(112 if len(LABELS)>6 else 80)
        where=(ids%(GRID*GRID)).unsqueeze(1).expand(-1,geometry.shape[1],-1)
        values=geometry.flatten(2).gather(2,where).transpose(1,2)
        return scores,ids,values


class ParkedVehicleHead(nn.Module):
    def __init__(self):
        super().__init__()
        self.refine=nn.Sequential(nn.Conv2d(48,24,1),nn.ReLU(),
                                  nn.Conv2d(24,24,3,padding=1,groups=24),nn.ReLU())
        self.heat=nn.Conv2d(24,1,1)
        self.geometry=nn.Conv2d(24,12,1)
        nn.init.constant_(self.heat.bias,-3.5)

    def forward(self,features):
        refined=self.refine(features)
        return self.heat(refined),self.geometry(refined)


class ParkedVehicleDetector(nn.Module):
    """Keep the trained road-user hypotheses and append a stationary-vehicle head."""
    def __init__(self,base,head,include_base=True):
        super().__init__()
        self.base,self.head,self.include_base=base,head,include_base

    @staticmethod
    def peaks(logits,geometry,count):
        heat=logits.sigmoid()
        scores,indices=(heat*(heat==F.max_pool2d(heat,3,1,1))).flatten(1).topk(count)
        where=(indices%(GRID*GRID)).unsqueeze(1).expand(-1,geometry.shape[1],-1)
        return scores,indices,geometry.flatten(2).gather(2,where).transpose(1,2)

    def predict_parked(self,rgb):
        return self.head(self.base.features(rgb))

    def forward(self,tiles):
        features=self.base.features(tiles.permute(0,3,1,2).float()/255)
        parked=self.peaks(*self.head(features),24)
        if not self.include_base:return parked
        base=self.peaks(self.base.heat(features),self.base.geometry(features),112)
        scores,indices,geometry=parked
        return (torch.cat((base[0],scores),1),torch.cat((base[1],indices+len(STREET_LABELS)*GRID*GRID),1),
                torch.cat((base[2],geometry),1))


def predictions(scores,ids,geometry):
    ix=ids%GRID;iy=ids//GRID%GRID
    centres=(np.stack([ix,iy],-1)+geometry[:,:2].clip(0,1))/GRID
    extent=np.exp(geometry[:,2:4].clip(-4,4))/32
    boxes=np.concatenate([centres-extent/2,centres+extent/2],axis=1).clip(0,1)
    return [(int(i//GRID**2),float(s),b,g) for i,s,b,g in zip(ids,scores,boxes,geometry) if s>=.06]


@torch.inference_mode()
def evaluate(wrapper,rows,device,thresholds=None,*,orientation=False):
    cases=[[] for _ in LABELS];total=np.zeros(len(LABELS),int)
    headings={label:[] for label in VEHICLES}
    for off in range(0,len(rows),6):
        batch=rows[off:off+6]
        output=[x.cpu().numpy() for x in wrapper(torch.from_numpy(np.stack([r[0] for r in batch])).to(device))]
        for j,row in enumerate(batch):
            boxes=row[5];labels=row[4];total+=np.bincount(labels,minlength=len(LABELS))
            used=set()
            for kind,s,b,g in predictions(*(x[j] for x in output)):
                if not row[6][kind]:
                    continue
                inter=np.maximum(0,np.minimum(boxes[:,2:],b[2:])-np.maximum(boxes[:,:2],b[:2])).prod(1)
                iou=inter/np.maximum(1e-9,(boxes[:,2:]-boxes[:,:2]).prod(1)+(b[2:]-b[:2]).prod()-inter)
                best=next((int(i) for i in np.argsort(-iou) if labels[i]==kind and i not in used),None)
                match=best is not None and iou[best]>=.30
                if match:
                    used.add(best)
                    label=LABELS[kind]
                    if orientation and label in headings:
                        truth=row[3][best]
                        true_yaw=math.atan2(truth[7],truth[8])
                        signed=math.atan2(g[7],g[8])
                        strength=math.hypot(g[7],g[8])
                        axis=.5*math.atan2(g[10],g[11]) if len(g)>10 and math.hypot(g[10],g[11])>.32 else signed
                        signed_error=abs(math.remainder(signed-true_yaw,math.tau))
                        axis_error=abs(math.remainder(axis-true_yaw,math.pi))
                        headings[label].append((s,strength,math.degrees(signed_error),math.degrees(axis_error)))
                cases[kind].append((s,match))
    metrics={};chosen=[]
    for i,label in enumerate(LABELS):
        best=-1;result={}
        for cut in ([thresholds[i]] if thresholds is not None else np.arange(.12,.77,.025)):
            detected=[m for s,m in cases[i] if s>=cut]
            tp=sum(detected);p=tp/max(1,len(detected));r=tp/max(1,total[i])
            # Prefer repeatable measurements, with a higher penalty for false positives.
            beta_squared=.28 if label in (4,9,10,15) else .5
            score=(1+beta_squared)*p*r/max(.0001,beta_squared*p+r)
            if score>best:
                best=score;result=dict(threshold=round(float(cut),3),truth=int(total[i]),tp=int(tp),
                                       fp=len(detected)-int(tp),precision=round(p,4),recall=round(r,4))
        metrics[str(label)]=result;chosen.append(result["threshold"])
    if not orientation:
        return metrics,chosen
    evaluation={}
    for label,cases_by_class in headings.items():
        matched=[(strength,nose,axis) for score,strength,nose,axis in cases_by_class
                 if score>=chosen[LABELS.index(label)]]
        confident=[nose for strength,nose,_ in matched if strength>=.52]
        evaluation[str(label)]=dict(
            matched=len(matched),confident=len(confident),
            reversed_fraction=round(sum(x>90 for x in confident)/len(confident),4) if confident else None,
            nose_median_deg=round(float(np.median(confident)),2) if confident else None,
            axis_median_deg=round(float(np.median([axis for _,_,axis in matched])),2) if matched else None)
    return metrics,chosen,evaluation


def train(folder,out,steps,batch,checkpoint=None,extra=(),vehicle_axes=False):
    torch.manual_seed(8471);rng=np.random.default_rng(8471)
    torch.set_num_threads(3);cv2.setNumThreads(1)
    device=torch.device("cuda" if torch.cuda.is_available() else "cpu")
    train_set=load(folder,"train",vehicle_axes)
    val=load(folder,"val",vehicle_axes);test=load(folder,"test",vehicle_axes)
    added=0
    for source in extra:
        additional=load(source,"train",vehicle_axes)
        added+=len(additional)
        train_set.extend(additional)
        val.extend(load(source,"val",vehicle_axes))
        test.extend(load(source,"test",vehicle_axes))
    if not train_set or not val or not test:raise ValueError("All three geographical splits are required")
    print("photos",len(train_set),len(val),len(test),device,flush=True)
    net=StreetCentres()
    state=torch.load(checkpoint,map_location="cpu",weights_only=True) if checkpoint else None
    if len(LABELS)!=net.heat.out_channels:
        net.heat=nn.Conv2d(48,len(LABELS),1)
        nn.init.constant_(net.heat.bias,-3.5)
        if state is not None and len(state["heat.bias"])<len(LABELS):
            size=len(state["heat.bias"])
            state["heat.weight"]=torch.cat((state["heat.weight"],net.heat.weight.detach()[size:]))
            state["heat.bias"]=torch.cat((state["heat.bias"],net.heat.bias.detach()[size:]))
    if vehicle_axes:
        net.geometry=nn.Conv2d(48,12,1)
        if state is not None and len(state["geometry.bias"])==10:
            state["geometry.weight"]=torch.cat((state["geometry.weight"],net.geometry.weight.detach()[10:]))
            state["geometry.bias"]=torch.cat((state["geometry.bias"],net.geometry.bias.detach()[10:]))
    if state is not None:
        net.load_state_dict(state)
    net.to(device,memory_format=torch.channels_last)
    opt=torch.optim.AdamW(net.parameters(),lr=.0012 if not checkpoint else .00045,weight_decay=.0002)
    sched=torch.optim.lr_scheduler.CosineAnnealingLR(opt,T_max=steps,eta_min=.00008)
    scaler=torch.cuda.amp.GradScaler(enabled=device.type=="cuda")
    out.mkdir(parents=True,exist_ok=True)
    novel=np.flatnonzero([len(row[6])>6 and row[6][-1] for row in train_set])
    for i in range(steps):
        opt.zero_grad(set_to_none=True)
        indices=rng.integers(len(train_set),size=batch)
        if len(novel):
            indices[:batch//2]=rng.choice(novel,size=batch//2)
        loss=loss_batch(net,train_set,indices,rng,device)
        scaler.scale(loss).backward();scaler.unscale_(opt)
        torch.nn.utils.clip_grad_norm_(net.parameters(),8.)
        previous_scale=scaler.get_scale()
        scaler.step(opt);scaler.update()
        if scaler.get_scale()>=previous_scale:sched.step()
        if (i+1)%100==0:print("step",i+1,round(float(loss),3),flush=True)
    net.eval();torch.save(net.state_dict(),out/"wide_traffic.pt")
    wrapper=Peaks(net).eval();validation,cuts=evaluate(wrapper,val,device)
    test_metrics,_,direction=evaluate(wrapper,test,device,cuts,orientation=True)
    path=out/"wide_traffic.onnx"
    sample=torch.zeros(6,SIDE,SIDE,3,dtype=torch.uint8,device=device)
    torch.onnx.export(wrapper,sample,path,input_names=["tiles"],output_names=["scores","indices","geometry"],opset_version=17)
    report=dict(version=3 if len(LABELS)>6 else 2 if vehicle_axes else 1,
                side=SIDE,stride=STRIDE,labels=LABELS,thresholds=cuts,sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                train_images=len(train_set),validation_images=len(val),test_images=len(test),steps=steps,
                vehicle_view_train_images=added,split="Contiguous disjoint route segments with gaps",box_iou=.30,
                validation=validation,test=test_metrics,heading_test=direction)
    (out/"wide_traffic.json").write_text(json.dumps(report,indent=2)+"\n",encoding="utf8")
    print(json.dumps(report),flush=True)


@torch.inference_mode()
def parked_positive_weights(net,rows,device,amount):
    # Use the starting head to find weak centres in the training split.
    # Min-pixel dimension captures side-on and clipped bodies that span few cells.
    result=[]
    for start in range(0,len(rows),16):
        group=rows[start:start+16]
        rgb=torch.from_numpy(np.stack([row[0] for row in group])).to(device).permute(0,3,1,2)/255
        logits,_=net(rgb)
        peaks=F.max_pool2d(logits.sigmoid(),3,1,1).flatten(1).cpu().numpy()
        for row,confidence in zip(group,peaks):
            cells,geometry=row[2:4]
            size=np.exp(geometry[:,2:4])/32
            distance=np.exp(geometry[:,6])/size.max(axis=1)
            distant=np.clip((distance-12)/25,0,1)
            small=np.clip((23-SIDE*size.min(axis=1))/18,0,1)
            result.append((1+amount*(.55*distant+.45*small)*(1-confidence[cells])).astype(np.float32))
    return result


def parked_background_files(folder,rng,count):
    # Earlier road traffic captures contain many labelled buses and moving
    # vehicles without the stationary parking actors.
    useful=[]
    for file in sorted(folder.glob("train_*.json")):
        meta=json.loads(file.read_bytes())
        if 2 not in meta.get("annotated_labels",STREET_LABELS[:6]):continue
        sources=meta["targets"]
        if any(x.get("parked") for x in sources):continue
        if not any(x["label"] in VEHICLES for x in sources):continue
        useful.append(file)
    return sorted(rng.choice(useful,min(count,len(useful)),replace=False)) if useful else []


def train_parking(folder,out,steps,batch,checkpoint,base_registry,extra=(),head_checkpoint=None,
                  hard_negative_weight=0,hard_positive_weight=0,negative_folder=None):
    global LABELS
    LABELS=(2,)
    torch.manual_seed(8471);rng=np.random.default_rng(8471)
    torch.set_num_threads(3);cv2.setNumThreads(1)
    device=torch.device("cuda" if torch.cuda.is_available() else "cpu")
    train_set=load(folder,"train",vehicle_axes=True,parked_only=True)
    validation=load(folder,"val",vehicle_axes=True,parked_only=True)
    test=load(folder,"test",vehicle_axes=True,parked_only=True)
    for capture in extra:
        train_set.extend(load(capture,"train",vehicle_axes=True,parked_only=True))
        validation.extend(load(capture,"val",vehicle_axes=True,parked_only=True))
        test.extend(load(capture,"test",vehicle_axes=True,parked_only=True))
    background=parked_background_files(negative_folder,rng,96) if negative_folder else []
    if background:
        train_set.extend(load(negative_folder,"train",vehicle_axes=True,parked_only=True,files=background))
    if not (train_set and validation and test):raise ValueError("Independent parked-vehicle splits are required")
    print("parking photos",len(train_set),len(validation),len(test),device,flush=True)
    base=StreetCentres()
    base.heat=nn.Conv2d(48,len(STREET_LABELS),1)
    base.geometry=nn.Conv2d(48,12,1)
    base.load_state_dict(torch.load(checkpoint,map_location="cpu",weights_only=True))
    base.requires_grad_(False).eval()
    head=ParkedVehicleHead()
    if head_checkpoint:
        head.load_state_dict(torch.load(head_checkpoint,map_location="cpu",weights_only=True))
    net=ParkedVehicleDetector(base,head)
    base.to(device,memory_format=torch.channels_last);head.to(device,memory_format=torch.channels_last)
    positive_weights=parked_positive_weights(net.predict_parked,train_set,device,hard_positive_weight) if hard_positive_weight else None
    opt=torch.optim.AdamW(head.parameters(),lr=.00045 if head_checkpoint else .0016,weight_decay=.0002)
    schedule=torch.optim.lr_scheduler.CosineAnnealingLR(opt,T_max=steps,eta_min=.00008 if head_checkpoint else .0002)
    for i in range(steps):
        opt.zero_grad(set_to_none=True)
        loss=loss_batch(net.predict_parked,train_set,rng.integers(len(train_set),size=batch),rng,device,
                        hard_negative_weight=hard_negative_weight,positive_weights=positive_weights)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(head.parameters(),8)
        opt.step();schedule.step()
        if (i+1)%75==0:print("step",i+1,round(float(loss),3),flush=True)
    net.eval()
    parked=ParkedVehicleDetector(base,head,include_base=False).eval()
    val,cuts=evaluate(parked,validation,device)
    metrics,_,direction=evaluate(parked,test,device,cuts,orientation=True)
    out.mkdir(parents=True,exist_ok=True)
    path=out/"wide_traffic.onnx"
    sample=torch.zeros(6,SIDE,SIDE,3,dtype=torch.uint8,device=device)
    torch.onnx.export(net,sample,path,input_names=["tiles"],output_names=["scores","indices","geometry"],opset_version=17)
    report=json.loads(base_registry.read_bytes())
    if (report["side"],report["labels"])!=(SIDE,list(STREET_LABELS)):
        raise ValueError("Base model calibration and exported parking model must match")
    report["base_sha256"]=report["sha256"]
    report["sha256"]=hashlib.sha256(path.read_bytes()).hexdigest()
    report["parked_proposals"]=dict(threshold=cuts[0],validation=val["2"],test=metrics["2"],heading_test=direction["2"],
                                     train_images=len(train_set),validation_images=len(validation),test_images=len(test),steps=steps)
    if hard_negative_weight:
        report["parked_proposals"]["hard_negative_weight"]=hard_negative_weight
    if hard_positive_weight:
        report["parked_proposals"]["hard_positive_weight"]=hard_positive_weight
    if background:
        report["parked_proposals"]["negative_traffic_images"]=len(background)
    (out/"wide_traffic.json").write_text(json.dumps(report,indent=2)+"\n",encoding="utf8")
    torch.save(head.state_dict(),out/"parked_head.pt")
    print(json.dumps(report["parked_proposals"]),flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("folder",type=Path);p.add_argument("output",type=Path)
    p.add_argument("--steps",type=int,default=1250);p.add_argument("--batch",type=int,default=12)
    p.add_argument("--checkpoint",type=Path);p.add_argument("--side",type=int,choices=(320,384,448),default=384)
    p.add_argument("--extra",type=Path,action="append",default=[],help="Additional geographically separated capture")
    p.add_argument("--vehicle-axes",action="store_true",help="Learn an unsigned vehicle body axis as well as the front")
    p.add_argument("--street-classes",action="store_true",help="Include trees, bicycle riders, scooter riders and child pedestrians")
    p.add_argument("--parked-head",type=Path,metavar="BASE_REGISTRY",help="Train a parked vehicle head on top of the frozen base checkpoint")
    p.add_argument("--parked-checkpoint",type=Path,help="Continue training an exported parked vehicle head")
    p.add_argument("--parked-hard-negative-weight",type=float,default=0,help="Penalize high-scoring background peaks in the parking head")
    p.add_argument("--parked-hard-positive-weight",type=float,default=0,help="Emphasize small and distant parked centres missed by the starting head")
    p.add_argument("--parked-negative-folder",type=Path,help="Add labelled road traffic from a capture without parking actors")
    a=p.parse_args();SIDE=a.side;GRID=SIDE//STRIDE
    if not math.isfinite(a.parked_hard_negative_weight) or a.parked_hard_negative_weight<0:
        p.error("--parked-hard-negative-weight must be finite and non-negative")
    if not math.isfinite(a.parked_hard_positive_weight) or a.parked_hard_positive_weight<0:
        p.error("--parked-hard-positive-weight must be finite and non-negative")
    if a.street_classes:
        LABELS=STREET_LABELS
    if a.parked_head:
        if not a.checkpoint:p.error("--parked-head requires --checkpoint")
        train_parking(a.folder,a.output,a.steps,a.batch,a.checkpoint,a.parked_head,a.extra,a.parked_checkpoint,
                      a.parked_hard_negative_weight,a.parked_hard_positive_weight,a.parked_negative_folder)
    else:
        if a.parked_checkpoint:p.error("--parked-checkpoint requires --parked-head")
        if a.parked_hard_positive_weight or a.parked_negative_folder:p.error("Parked training options require --parked-head")
        if a.parked_hard_negative_weight:p.error("--parked-hard-negative-weight requires --parked-head")
        train(a.folder,a.output,a.steps,a.batch,a.checkpoint,a.extra,a.vehicle_axes or a.street_classes)
