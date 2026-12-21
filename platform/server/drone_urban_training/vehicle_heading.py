"""Train and score a camera-only vehicle facing candidate on disjoint campus blocks."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from torch import nn
from torch.nn import functional as F

from intelligence.training.drone_urban.campus_capture import unpack_truth, verify_dataset
from intelligence.training.drone_urban.vehicle_heading import VEHICLES, upright_crop
from engine.simulation.campus_street_traffic import CampusStreetTraffic
from solutions.aam.flight_simulation.mission.campus_observation import campus_courses
from user_application.apps.web_dashboard.domains.camera_instances import MODEL_SHA256
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
from .__main__ import ROOT, RunLogger, write_json
from .road_user_observation import overlap


class HeadingNet(nn.Module):
    """Regress forward and lateral components; weak or conflicting cues give short vectors."""
    def __init__(self):
        super().__init__()
        layers = []
        channels = 3
        for width in (24, 40, 64):
            layers += [nn.Conv2d(channels, width, 3, padding=1), nn.BatchNorm2d(width),
                       nn.SiLU(), nn.MaxPool2d(2)]
            channels = width
        self.image = nn.Sequential(*layers, nn.AdaptiveAvgPool2d((3,3)), nn.Flatten())
        self.vector = nn.Sequential(nn.Linear(64*9+4, 96), nn.SiLU(), nn.Dropout(.18), nn.Linear(96,2))

    def forward(self, image, features):
        return self.vector(torch.cat((self.image(image),features),dim=1))



def matched_detector_crops(rows,cam,references):
    """Keep detector jitter and partial bounds only when the visible instance is unambiguous."""
    for camera,label,_,*bounds in rows:
        if camera!=cam or label not in VEHICLES:continue
        box=np.asarray(bounds,dtype=float)/640
        ranked=sorted(((overlap(bounds,ref*640),key) for key,kind,ref in references if kind==label),reverse=True)
        if not ranked or ranked[0][0]<.45 or (len(ranked)>1 and ranked[0][0]-ranked[1][0]<.12):continue
        yield ranked[0][1],label,box


def examples(workspace, datasets, split, traffic, log,detector=None):
    crops, metadata, targets, provenance = [], [], [], []
    for name in dict.fromkeys(datasets):
        folder = workspace/'datasets/drone_urban'/name
        records = json.loads((folder/'frames.json').read_bytes())
        definition = json.loads((folder/'campus_capture.json').read_bytes())
        rig = definition['calibration']
        ids = {actor: item[0] for actor,item in definition['dynamic_ids'].items()}
        # Older general-flight recordings can omit the actor time. Skip those views.
        rows = [r for r in records if r['split']==split and 'time_s' in r['pose']]
        checksum = verify_dataset(folder, records)
        start = len(crops)
        detector_counts={str(k):0 for k in VEHICLES}
        for row in rows:
            stem = folder/'frames'/row['stem']
            pose = row['pose']
            directions = {ids[a['id']]:a['heading_deg'] for a in traffic.sample(pose['time_s']) if a['id'] in ids}
            with Image.open(stem.with_suffix('.png')) as truth:
                _, labels, identities = unpack_truth(truth.convert('RGB'))
            with Image.open(stem.with_suffix('.jpg')) as source:
                atlas = np.asarray(source.convert('RGB'))
            h = len(labels)//2
            side = len(atlas)//2
            proposals=[]
            if detector and np.any(np.isin(labels,(2,12))):
                proposals=detector.instance_boxes(stem.with_suffix('.jpg').read_bytes())
                if proposals is None:raise ValueError('The registered RGB box detector is unavailable')
            for cam, mount in enumerate(rig['mounts']):
                y,x = divmod(cam,2)
                tile = atlas[y*side:(y+1)*side,x*side:(x+1)*side]
                lab = labels[y*h:(y+1)*h,x*h:(x+1)*h]
                identity = identities[y*h:(y+1)*h,x*h:(x+1)*h]
                vehicle = np.isin(lab,VEHICLES)
                references=[]
                for key in np.unique(identity[vehicle]):
                    v,u = np.nonzero((identity==key)&vehicle)
                    if len(u)<28:
                        continue
                    box = np.array([u.min(),v.min(),u.max()+1,v.max()+1])/h
                    references.append((key,int(lab[v[0],u[0]]),box))
                extra=list(matched_detector_crops(proposals,cam,references))
                for index,(key,label,box) in enumerate(references+extra):
                    if key not in directions:continue
                    crop = upright_crop(tile,box,mount,rig['hfov_deg'],pose['pitch_deg'],pose['roll_deg'])
                    if crop is None:
                        continue
                    patch,bearing,depression = crop
                    if index>=len(references):detector_counts[str(label)]+=1
                    angle = np.deg2rad(directions[key]-pose['heading_deg'])-bearing
                    crops.append(patch)
                    metadata.append([depression,*(int(label==k) for k in VEHICLES)])
                    targets.append([np.cos(angle),np.sin(angle)])
        provenance.append(dict(dataset=name,checksum=checksum,rows=len(rows),crops=len(crops)-start,
                               detector_crops=detector_counts,blocks=sorted({r['block'] for r in rows})))
        log.log('source','Read calibrated vehicle crops',data=provenance[-1])
    if not crops:
        raise ValueError('No vehicle crops with labelled heading in '+split)
    return (torch.as_tensor(np.stack(crops)).permute(0,3,1,2),
            torch.tensor(metadata,dtype=torch.float32),torch.tensor(targets,dtype=torch.float32)),provenance


@torch.no_grad()
def predictions(model,data,device):
    model.eval()
    images,features,target = data
    values = torch.cat([model(x.to(device).float()/255,f.to(device)).cpu()
                        for x,f in zip(images.split(128),features.split(128))])
    angle = torch.atan2(values[:,1],values[:,0])-torch.atan2(target[:,1],target[:,0])
    error = torch.rad2deg(torch.acos(torch.cos(angle).clamp(-1,1)))
    return features[:,1:].argmax(1).numpy(),values.norm(dim=1).numpy(),error.numpy()


def score(output,thresholds):
    labels,confidence,errors = output
    report = {}
    for i,label in enumerate(VEHICLES):
        eligible = labels==i
        e = errors[eligible & (confidence>=thresholds[str(label)])]
        report[str(label)] = dict(crops=int(eligible.sum()),estimated=len(e),within_30=int((e<=30).sum()),
                                  reversed=int((e>90).sum()),median_deg=float(np.median(e)) if len(e) else None)
    return report


def train(data,validation,run,epochs,seed):
    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    torch.manual_seed(seed)
    model = HeadingNet().to(device)
    opt = torch.optim.AdamW(model.parameters(),lr=.0015)
    x,feat,target = data
    weights = feat[:,1:] @ feat[:,1:].sum(0).clamp_min(1).rsqrt()
    best = float('inf')
    for epoch in range(epochs):
        model.train()
        for indices in torch.multinomial(weights,len(weights),replacement=True).split(96):
            if len(indices)<2:
                continue
            images = x[indices].to(device).float()/255
            y = target[indices].to(device).clone()
            mirror = torch.rand(len(indices),device=device)<.5
            images[mirror] = images[mirror].flip([-1])
            y[mirror,1] *= -1
            gain = .85+.30*torch.rand((len(indices),1,1,1),device=device)
            v = model((images*gain).clamp(0,1),feat[indices].to(device))
            loss = F.mse_loss(v,y)
            opt.zero_grad();loss.backward();opt.step()
        labels,_,errors = predictions(model,validation,device)
        macro = float(np.mean([np.mean(errors[labels==i]) for i in np.unique(labels)]))
        if macro<best:
            best = macro
            torch.save(model.state_dict(),run.run_dir/'heading.pt')
        run.log('epoch','Validation mean absolute direction error',data=dict(epoch=epoch+1,macro_deg=macro))
    model.load_state_dict(torch.load(run.run_dir/'heading.pt',weights_only=True,map_location=device))
    return model,device


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for split in ('train','val','test'):
        p.add_argument('--'+split,required=True,nargs='+')
    p.add_argument('--epochs',type=int,default=28)
    p.add_argument('--detector-crops',action='store_true',help='Add uniquely matched general-detector crops from training blocks')
    p.add_argument('--seed',type=int,default=5243)
    args=p.parse_args()
    if args.epochs<1 or any(Path(n).name!=n or n in ('.','..') for n in args.train+args.val+args.test):
        p.error('Expected dataset directory names and at least one epoch')
    work=ROOT/'data/workspace'
    log=RunLogger(work,'drone_vehicle_heading',vars(args))
    print(log.run_id,flush=True)
    try:
        site,courses=campus_courses(ROOT/'data/simulation/drone')
        traffic=CampusStreetTraffic(site,courses['campus_loop'].launch_ne_m)
        data,a=examples(work,args.train,'train',traffic,log,UrbanPerception(work) if args.detector_crops else None)
        if args.detector_crops and not any(sum(row['detector_crops'].values()) for row in a):
            raise ValueError('No general-detector training crops matched a labelled vehicle')
        val,b=examples(work,args.val,'val',traffic,log)
        model,device=train(data,val,log,args.epochs,args.seed)
        validation=predictions(model,val,device)
        # Fix per-class thresholds before loading test captures. An unsupported class can abstain.
        thresholds={str(k):max(2.,float(validation[1].max()+1)) for k in VEHICLES}
        for i,k in enumerate(VEHICLES):
            for cut in np.arange(.25,1,.05):
                e=validation[2][(validation[0]==i)&(validation[1]>=cut)]
                if len(e)>=24 and (e<=30).mean()>=.80 and (e>90).mean()<=.05:
                    thresholds[str(k)]=float(cut)
                    break
        test,c=examples(work,args.test,'test',traffic,log)
        outcome=predictions(model,test,device)
        unrestricted={str(k):0 for k in VEHICLES}
        report=dict(source='simulated RGB vehicle crops',training_detector=MODEL_SHA256 if args.detector_crops else None,
                    sha256=hashlib.sha256((log.run_dir/'heading.pt').read_bytes()).hexdigest(),
                    thresholds=thresholds,datasets=dict(train=a,val=b,test=c),
                    validation=score(validation,thresholds),test=score(outcome,thresholds),
                    all_validation=score(validation,unrestricted),all_test=score(outcome,unrestricted))
        write_json(log.run_dir/'heading.json',report)
        log.finish('completed')
        print(json.dumps(report['test']),flush=True)
    except Exception as exc:
        log.finish('failed',str(exc))
        raise

if __name__=='__main__':
    main()

