"""Fit an anchor-free centre, observed outline and metric surface predictor to fisheye RGB."""
import copy
import math

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from torchvision.models import MobileNet_V3_Small_Weights, mobilenet_v3_small

from .street_instance_frames import LABELS, SIDE, STRIDE

GRID = SIDE // STRIDE


class StreetCentres(nn.Module):
    def __init__(self):
        super().__init__()
        backbone = mobilenet_v3_small(weights=MobileNet_V3_Small_Weights.IMAGENET1K_V1).features
        cuts = (0, 2, 4, 9, 12)
        self.stages = nn.ModuleList(backbone[a:b] for a,b in zip(cuts,cuts[1:]))
        self.lateral = nn.ModuleList(nn.Conv2d(c,32,1) for c in (16,24,48,96))
        self.refine = nn.Sequential(nn.Conv2d(32,48,3,padding=1,bias=False),nn.BatchNorm2d(48),nn.ReLU(),
                                    nn.Conv2d(48,48,3,padding=1,bias=False),nn.BatchNorm2d(48),nn.ReLU())
        self.heat = nn.Conv2d(48,len(LABELS),1)
        self.geometry = nn.Conv2d(48,10,1)
        nn.init.constant_(self.heat.bias, -3.5)
        # The tenth channel estimates whether the visible fragment supports a range.
        self.register_buffer("mean",torch.tensor([.485,.456,.406]).view(1,3,1,1))
        self.register_buffer("std",torch.tensor([.229,.224,.225]).view(1,3,1,1))

    def features(self,x):
        x = (x-self.mean)/self.std
        layers = []
        for stage, lateral in zip(self.stages,self.lateral):
            x = stage(x)
            layers.append(lateral(x))
        top = layers[-1]
        for low in reversed(layers[:-1]):
            top = low + F.interpolate(top, scale_factor=2, mode="bilinear", align_corners=False)
        return self.refine(top)

    def forward(self,x):
        features = self.features(x)
        return self.heat(features),self.geometry(features)


def raster(objects, flip):
    heat = np.zeros((len(LABELS),GRID,GRID),np.float32)
    indices, values = [], []
    for row in objects:
        label, u, v, w, h, dx, dy, distance, height, breadth, valid = row
        if flip:
            u, dx = 1-u, -dx
        px, py = u*GRID, v*GRID
        x,y = min(GRID-1,int(px)),min(GRID-1,int(py))
        radius = int(np.clip(min(w,h)*GRID*.28, 0, 6))
        left,right = max(0,x-radius),min(GRID,x+radius+1)
        top,bottom = max(0,y-radius),min(GRID,y+radius+1)
        xx, yy = np.ogrid[top:bottom,left:right]
        peak = np.exp(-((xx-y)**2+(yy-x)**2)/(2*max(.5,(2*radius+1)/6)**2))
        patch = heat[int(label),top:bottom,left:right]
        np.maximum(patch,peak,out=patch)
        indices.append(y*GRID+x)
        values.append([px-x,py-y,math.log(w*32),math.log(h*32),dx,dy,
                       math.log(distance*max(w,h)),math.log(height),math.log(breadth),valid])
    return heat, indices, values


def train_batch(model, images, objects, batch, device, rng):
    rgb, heat, location, coords = [], [], [], []
    for j,index in enumerate(batch):
        flip = rng.random() < .5
        rgb.append(images[index][:,::-1] if flip else images[index])
        target, indices, values = raster(objects[index],flip)
        heat.append(target)
        location.extend(j*GRID*GRID+idx for idx in indices)
        coords.extend(values)
    x = torch.from_numpy(np.stack(rgb)).to(device).permute(0,3,1,2).float().div_(255)
    colour = torch.empty((len(batch),3,1,1),device=device).uniform_(.93,1.07)
    exposure = torch.empty((len(batch),1,1,1),device=device).uniform_(.80,1.18)
    x = (x*colour*exposure).clamp_(0,1)
    target = torch.from_numpy(np.stack(heat)).to(device)
    with torch.autocast(device_type=device.type,enabled=device.type=="cuda",dtype=torch.float16):
        logits, raw = model(x)
    pred = logits.float().sigmoid().clamp(1e-5,1-1e-5)
    positive = target.eq(1)
    focal = -((1-pred).square()*pred.log()*positive +
              pred.square()*torch.log1p(-pred)*(1-target).pow(4)*~positive).sum()/max(1,len(coords))
    if not coords:
        return focal
    reg = raw.float().permute(0,2,3,1).reshape(-1,10)[location]
    y = torch.tensor(coords,device=device,dtype=torch.float32)
    loss = F.smooth_l1_loss(reg[:,:4],y[:,:4],beta=.16)
    validity = F.binary_cross_entropy_with_logits(reg[:,9],y[:,9])
    good = y[:,9] > 0
    if good.any():
        metric = F.smooth_l1_loss(reg[good,4:9],y[good,4:9],beta=.12,reduction="none")
        loss = loss + (metric * reg.new_tensor([1,1,2.5,1,1])).mean()
    return focal + 3*loss + .25*validity


@torch.inference_mode()
def validate(model, images, truth, device, selection_labels):
    from .street_centre_output import centre_candidates
    model.eval()
    levels = [.16,.24,.32,.40,.50,.60,.70,.80]
    counters = np.zeros((len(LABELS),len(levels),3),int)
    residuals = [[[] for _ in levels] for _ in LABELS]
    for start in range(0,len(images),32):
        x = torch.from_numpy(np.stack(images[start:start+32])).to(device).permute(0,3,1,2).float()/255
        logits, reg = model(x)
        scores = logits.sigmoid()
        peaks = scores * (scores==F.max_pool2d(scores,3,stride=1,padding=1))
        for k,(peak,geo) in enumerate(zip(peaks.cpu().numpy(),reg.cpu().numpy())):
            predictions = centre_candidates(peak,geo,[levels[0]]*len(LABELS),limit=64)
            actual = truth[start+k]
            for label in range(len(LABELS)):
                group = actual[(actual[:,0]==label)&(actual[:,7]>=1)&(actual[:,7]<=26)]
                proposals = [p for p in predictions if p["channel"]==label]
                paired=set()
                matches=[]
                for p in proposals:
                    l,t,r,b=p["box"]
                    options=[]
                    for i,obj in enumerate(group):
                        if i in paired:
                            continue
                        u,v,w,h=obj[1:5]
                        a=max(0,min(r,u+w/2)-max(l,u-w/2))*max(0,min(b,v+h/2)-max(t,v-h/2))
                        iou=a/max(1e-8,(r-l)*(b-t)+w*h-a)
                        if iou>=.30:
                            options.append((iou,i))
                    if options:
                        _,i=max(options)
                        paired.add(i)
                        obj=group[i]
                        error=abs(p["range"]-obj[7]) if obj[10] and p["support"]>=.5 else None
                        matches.append((p["score"],error))
                for j,level in enumerate(levels):
                    total=sum(p["score"]>=level for p in proposals)
                    selected=[e for q,e in matches if q>=level]
                    counters[label,j]+=[len(group),total,len(selected)]
                    residuals[label][j].extend(float(e) for e in selected if e is not None)
    result = {}
    objective = []
    for i,label in enumerate(LABELS):
        f1 = 2*counters[i,:,2]/np.maximum(1,counters[i,:,0]+counters[i,:,1])
        j=int(np.argmax(f1))
        n,p,m=counters[i,j].tolist()
        errors=residuals[i][j]
        entry=dict(threshold=levels[j],truth=n,predicted=p,matched=m,f1=float(f1[j]),
                   metric_samples=len(errors),range_mae=float(np.mean(errors)) if errors else None,
                   range_p90_m=float(np.percentile(errors,90)) if errors else None)
        result[str(label)]=entry
        if label in selection_labels and n>=12:
            objective.append(float(f1[j])*sum(e<=2 for e in errors)/max(1,m))
    return result, float(np.mean(objective)) if objective else 0.


def train(training, validation, epochs, steps, batch_size, seed, progress, selection_labels=LABELS):
    images, targets = training
    valid_images, valid_targets = validation
    device=torch.device("cuda" if torch.cuda.is_available() else "cpu")
    torch.set_num_threads(4)
    torch.manual_seed(seed)
    rng=np.random.default_rng(seed)
    model=StreetCentres().to(device,memory_format=torch.channels_last)
    optimizer=torch.optim.AdamW([{"params":model.stages.parameters(),"lr":.00065},
                                 {"params":[p for name,p in model.named_parameters() if not name.startswith("stages.")],"lr":.0016}],
                                weight_decay=.0001)
    schedule=torch.optim.lr_scheduler.CosineAnnealingLR(optimizer,epochs,eta_min=.00008)
    scaler=torch.cuda.amp.GradScaler(enabled=device.type=="cuda")
    pools=[np.flatnonzero([np.any(t[:,0]==i) for t in targets]) for i in range(len(LABELS))]
    pools=[p for p in pools if len(p)]
    pool=np.arange(len(images))
    best, best_report, best_state, best_epoch=-1,None,None,0
    for epoch in range(1,epochs+1):
        model.train()
        losses=[]
        for _ in range(steps):
            # Uniform road images include empty lenses. Balanced positives keep rare vehicles in every epoch.
            count=batch_size//2
            sample=list(rng.choice(pool,batch_size-count))
            sample.extend(rng.choice(pools[rng.integers(len(pools))]) for _ in range(count))
            optimizer.zero_grad(set_to_none=True)
            loss=train_batch(model,images,targets,sample,device,rng)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            nn.utils.clip_grad_norm_(model.parameters(),10)
            scaler.step(optimizer)
            scaler.update()
            losses.append(float(loss.detach()))
        schedule.step()
        report,score=validate(model,valid_images,valid_targets,device,selection_labels)
        if score>best:
            best,best_report,best_epoch=score,report,epoch
            best_state=copy.deepcopy(model.state_dict())
        progress(epoch,float(np.mean(losses)),score,report)
    model.load_state_dict(best_state)
    model.eval()
    return model,best_report,best_epoch

