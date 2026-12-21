"""Refine visual distinctions among adult, child, bicycle and scooter image regions."""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from scipy.optimize import linear_sum_assignment
import torch
from torch import nn
from torch.nn import functional as F

from .rider_regions import LABELS,SIDE,rider_region


class RiderAppearance(nn.Module):
    def __init__(self):
        super().__init__()
        self.features=nn.Sequential(
            nn.Conv2d(3,20,5,stride=2,padding=2,bias=False),nn.BatchNorm2d(20),nn.SiLU(),
            nn.Conv2d(20,32,3,stride=2,padding=1,bias=False),nn.BatchNorm2d(32),nn.SiLU(),
            nn.Conv2d(32,48,3,stride=2,padding=1,bias=False),nn.BatchNorm2d(48),nn.SiLU(),
            nn.Conv2d(48,56,3,padding=1,bias=False),nn.BatchNorm2d(56),nn.SiLU(),
            nn.AvgPool2d(3,stride=3),nn.Flatten(),nn.Linear(224,64),nn.SiLU(),nn.Linear(64,len(LABELS)))

    def forward(self,rgb):
        return self.features(rgb.permute(0,3,1,2).float()/127.5-1.)


def labelled_patches(folders,split,rng):
    rgb=[];labels=[]
    for folder in folders:
        for meta_path in sorted(folder.glob(split+'_*.json')):
            raw=json.loads(meta_path.read_bytes())
            candidates=[]
            for item in raw["targets"]:
                if item["label"] not in LABELS or item["pixels"]<15 or not item.get("projection_valid",True):
                    continue
                l,t,r,b=item["box"]
                if min(r-l,b-t)*448<3.2:
                    continue
                candidates.append(item)
            if not candidates:
                continue
            with Image.open(meta_path.with_suffix('.jpg')) as source:
                image=source.convert('RGB')
            for item in candidates:
                y=LABELS.index(item["label"])
                rgb.append(rider_region(image,item["box"]));labels.append(y)
                if split=="train" and y>0:
                    jitter=(rng.uniform(-.10,.10),rng.uniform(-.13,.13),rng.uniform(.88,1.16))
                    rgb.append(rider_region(image,item["box"],jitter=jitter));labels.append(y)
    return np.stack(rgb),np.asarray(labels,np.int64)


def detector_patches(folders,split,detector):
    """Use the imperfect image regions that the live appearance model receives."""
    size=detector.report['side']
    sources=[path for folder in folders for path in sorted(folder.glob(split+'_*.json'))]
    samples=[];labels=[]
    for first in range(0,len(sources),6):
        images=[];targets=[];atlas=Image.new('RGBA',(2*size,3*size))
        for i,path in enumerate(sources[first:first+6]):
            with Image.open(path.with_suffix('.jpg')) as raw:
                image=raw.convert('RGB')
            images.append(image)
            atlas.paste(image if image.size==(size,size) else image.resize((size,size)),((i%2)*size,(i//2)*size))
            targets.append([row for row in json.loads(path.read_bytes())['targets']
                if row['label'] in LABELS and row['pixels']>=12 and row.get('projection_valid',True)])
        rows=detector.detect(atlas.tobytes(),rgba=True)['rows']
        for i,(image,truth) in enumerate(zip(images,targets)):
            found=[r for r in rows if r[0]==i and r[1] in LABELS and r[2]>=.24 and
                   min(r[5]-r[3],r[6]-r[4])*size>=4.2 and (r[5]-r[3])*(r[6]-r[4])*size**2>=38]
            if not truth or not found:continue
            observed=np.asarray([r[3:7] for r in found]); labels_xy=np.asarray([r['box'] for r in truth])
            overlap=np.maximum(0,np.minimum(observed[:,None,2:],labels_xy[None,:,2:])-
                               np.maximum(observed[:,None,:2],labels_xy[None,:,:2])).prod(axis=2)
            union=(observed[:,2:]-observed[:,:2]).prod(axis=1)[:,None]+(labels_xy[:,2:]-labels_xy[:,:2]).prod(axis=1)-overlap
            iou=overlap/np.maximum(1e-9,union)
            det,actual=linear_sum_assignment(np.where(iou>=.25,-iou,1e3))
            for j,k in zip(det,actual):
                if iou[j,k]<.25:continue
                alternatives=np.delete(iou[j],k)
                if alternatives.size and alternatives.max()>iou[j,k]-.08:continue
                samples.append(rider_region(image,found[j][3:7]));labels.append(LABELS.index(truth[k]['label']))
    if not samples:raise ValueError('No supervised detector regions for '+split)
    return np.stack(samples),np.asarray(labels,np.int64)


@torch.inference_mode()
def evaluate(net,x,y,device):
    output=np.concatenate([net(torch.from_numpy(data).to(device)).softmax(dim=1).cpu().numpy()
                           for data in np.array_split(x,max(1,len(x)//256))])
    actual=output.argmax(1)
    out={}
    for i,label in enumerate(LABELS):
        positive=y==i
        out[str(label)]=dict(truth=int(positive.sum()),top_choice_recall=round(float((positive&(actual==i)).sum()/max(1,positive.sum())),4))
        for cutoff in (.62,.72,.80):
            predicted=(actual==i)&(output[:,i]>=cutoff)
            tp=int((positive&predicted).sum())
            out[str(label)][str(cutoff)]={"tp":tp,"fp":int(predicted.sum())-tp}
    return out


def train(folders,output,steps,batch,detector_folder=None):
    torch.manual_seed(16412)
    rng=np.random.default_rng(16412)
    torch.set_num_threads(3);cv2.setNumThreads(1)
    x,y=labelled_patches(folders,"train",rng)
    validation=labelled_patches(folders,"val",rng)
    held=labelled_patches(folders,"test",rng)
    detector_sets=None
    if detector_folder:
        from user_application.apps.web_dashboard.domains.camera_instances import WideTrafficDetector
        detector=WideTrafficDetector(detector_folder)
        detector.rider_engine=None
        detector_sets={split:detector_patches(folders,split,detector) for split in ('train','val','test')}
        detector_x,detector_y=detector_sets['train']
        x,y=np.concatenate((x,detector_x,detector_x)),np.concatenate((y,detector_y,detector_y))
        print('detector regions', {split:len(values[1]) for split,values in detector_sets.items()},flush=True)
    device=torch.device("cuda" if torch.cuda.is_available() else "cpu")
    net=RiderAppearance().to(device)
    opt=torch.optim.AdamW(net.parameters(),lr=.0016,weight_decay=.0004)
    decay=torch.optim.lr_scheduler.CosineAnnealingLR(opt,steps,eta_min=.0001)
    pools=[np.flatnonzero(y==i) for i in range(len(LABELS))]
    print(len(x),[len(p) for p in pools],len(validation[0]),len(held[0]),device,flush=True)
    for step in range(steps):
        indices=np.concatenate([rng.choice(pool,size=batch//len(pools)) for pool in pools])
        sample=torch.from_numpy(x[indices]).to(device).float()
        sample=(sample*torch.empty((len(indices),1,1,3),device=device).uniform_(.84,1.19)+
                torch.empty((len(indices),1,1,1),device=device).uniform_(-13,13)).clamp(0,255)
        if rng.random()<.5:
            sample=sample.flip(2)
        opt.zero_grad(set_to_none=True)
        loss=F.cross_entropy(net(sample),torch.from_numpy(y[indices]).to(device),label_smoothing=.035)
        loss.backward();opt.step();decay.step()
        if step%160==159:
            print(step+1,round(float(loss),3),flush=True)
    net.eval()
    output.mkdir(parents=True,exist_ok=True)
    model=output/"rider_appearance.onnx"
    torch.onnx.export(net,torch.zeros(2,SIDE,SIDE,3,dtype=torch.uint8,device=device),model,
                      input_names=["rgb"],output_names=["logits"],opset_version=17,
                      dynamic_axes={"rgb":{0:"regions"},"logits":{0:"regions"}})
    report=dict(sha256=hashlib.sha256(model.read_bytes()).hexdigest(),labels=LABELS,side=SIDE,
                train_patches=len(x),source_images=[folder.name for folder in folders],steps=steps,
                validation=evaluate(net,*validation,device),test=evaluate(net,*held,device))
    if detector_sets:
        report['detector_regions']={split:evaluate(net,*detector_sets[split],device) for split in ('val','test')}
    (output/"rider_appearance.json").write_text(json.dumps(report,indent=2)+"\n",encoding="utf8")
    print(json.dumps(report),flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output",type=Path)
    parser.add_argument("folders",nargs="+",type=Path)
    parser.add_argument("--steps",type=int,default=680)
    parser.add_argument("--batch",type=int,default=96)
    parser.add_argument("--detector",type=Path,help="Include matched regions from the deployed traffic detector")
    args=parser.parse_args()
    train(args.folders,args.output,args.steps,args.batch,args.detector)

