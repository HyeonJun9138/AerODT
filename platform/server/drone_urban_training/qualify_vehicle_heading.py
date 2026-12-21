"""Score directed vehicle headings on crops chosen by the deployed four-camera tracker."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image
import torch

from intelligence.training.drone_urban.vehicle_heading import VEHICLES, upright_crop
from engine.simulation.campus_street_traffic import CampusStreetTraffic
from solutions.aam.flight_simulation.mission.campus_observation import campus_courses
from user_application.apps.web_dashboard.domains.camera_instances import CATEGORIES, MODEL_SHA256
from .__main__ import ROOT, RunLogger, lock, write_json
from .vehicle_heading import HeadingNet


def receiver_crops(workspace, names, split, model):
    runs=workspace/'logs/runs'
    site,courses=campus_courses(ROOT/'data/simulation/drone')
    traffic=CampusStreetTraffic(site,courses['campus_loop'].launch_ne_m)
    results=[]
    checksums=[]
    seen=set()
    rig=None
    for name in names:
        path=runs/name/'objects.json'
        report=json.loads(path.read_bytes())
        if split!=report['split'] or report['instance_source']!='optical':
            raise ValueError('Expected receiver optical results for '+split)
        folder=workspace/'datasets/drone_urban'/report['dataset']
        definition=json.loads((folder/'campus_capture.json').read_bytes())
        if rig is not None and definition['calibration']!=rig:
            raise ValueError('Camera rigs differ across receiver runs')
        rig=definition['calibration']
        ids={entry[0]:actor for actor,entry in definition['dynamic_ids'].items()}
        frames={r['stem']:r for r in json.loads((folder/'frames.json').read_bytes())}
        checksums.append(dict(run=name,dataset=folder.name,capture=report['sha256'],street=report['street_model'],legacy=report['instance_model'],
                              source=report['model'],report=hashlib.sha256(path.read_bytes()).hexdigest()))
        for sample in report['samples']:
            row=frames[sample['stem']]
            pose=row['pose']
            if row['split']!=split:raise ValueError('Capture split mismatch')
            exposure=(report['sha256'],row['stem'])
            if exposure in seen:raise ValueError('Receiver runs repeat the same exposure')
            seen.add(exposure)
            matches={track:actor for actor,track,label,_ in sample['matches'] if label in VEHICLES}
            actors={a['id']:a for a in traffic.sample(sample['time_s'])}
            atlas=None
            patches,features,indices,bearings=[],[],[],[]
            for obj in sample['observed_objects']:
                label=obj['label']
                if label not in VEHICLES:continue
                identity=matches.get(obj['id'])
                truth=actors.get(ids.get(identity))
                # Parking spaces can have visible instances but no labelled nose in the actor catalogue.
                result=dict(label=label,run=name,stem=row['stem'],block=row['block'],track=obj['id'],target=truth['heading_deg'] if truth else None,detector=None,
                            associated=identity is not None,current=obj['bodyHeadingDeg'],candidate=None,confidence=None)
                results.append(result)
                region=obj['imageRegion']
                if region is None:continue
                # Earlier receivers did not record the box producer. Only vans were
                # exclusively detected by the street head in those recordings.
                result['detector']=region.get('detector','street' if label==11 else 'unknown')
                if result['detector'] not in ('street','legacy'):continue
                if atlas is None:
                    with Image.open(folder/'frames'/(row['stem']+'.jpg')) as image:
                        atlas=np.asarray(image.convert('RGB'))
                h=len(atlas)//2
                cam=region['cam'];y,x=divmod(cam,2)
                patch=upright_crop(atlas[y*h:(y+1)*h,x*h:(x+1)*h],np.array(region['box'])/definition['size'],
                                   rig['mounts'][cam],rig['hfov_deg'],pose['pitch_deg'],pose['roll_deg'])
                if patch is None:continue
                rgb,bearing,depression=patch
                indices.append(len(results)-1);patches.append(rgb);bearings.append(bearing)
                features.append([depression,*(int(label==k) for k in VEHICLES)])
            if patches:
                with torch.no_grad():
                    vectors=model(torch.as_tensor(np.stack(patches)).permute(0,3,1,2).float()/255,
                                  torch.tensor(features,dtype=torch.float32)).numpy()
                for i,b,v in zip(indices,bearings,vectors):
                    results[i].update(candidate=float((pose['heading_deg']+np.rad2deg(b+np.arctan2(v[1],v[0])))%360),
                                      confidence=float(np.linalg.norm(v)))
    return results,checksums,rig


def count(rows,cut,detector):
    reference=[r for r in rows if r['target'] is not None]
    emitted=[r for r in rows if r['detector']==detector and cut is not None and r['confidence'] is not None and r['confidence']>=cut]
    valid=[r for r in emitted if r['target'] is not None]
    errors=[abs((r['candidate']-r['target']+180)%360-180) for r in valid]
    return dict(tracks=len(rows),matched=len(reference),estimated=len(valid),within_30=sum(e<=30 for e in errors),
                reversed=sum(e>90 for e in errors),median_deg=float(np.median(errors)) if errors else None,
                blocks=sorted({r['block'] for r in valid}),unmatched_with_estimate=sum(not r['associated'] for r in emitted),
                original_directed=sum(r['current'] is not None for r in reference))


def checkpoint(folder):
    report=json.loads((folder/'heading.json').read_bytes())
    weights=folder/'heading.pt'
    if hashlib.sha256(weights.read_bytes()).hexdigest()!=report['sha256']:
        raise ValueError('Facing checkpoint checksum mismatch')
    model=HeadingNet().eval()
    model.load_state_dict(torch.load(weights,weights_only=True,map_location='cpu'))
    return model,report['sha256']


class ClassHeadings(torch.nn.Module):
    """Publish the same per-class checkpoint choice that the receiver trials score."""
    def __init__(self,candidate,retained,labels):
        super().__init__()
        self.candidate=candidate
        self.retained=retained
        self.register_buffer('use_retained',torch.tensor([float(k in labels) for k in VEHICLES]))

    def forward(self,image,features):
        keep=(features[:,1:]*self.use_retained).sum(dim=1,keepdim=True)>.5
        return torch.where(keep,self.retained(image,features),self.candidate(image,features))


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--model',required=True)
    p.add_argument('--retain-model',help='Keep this validated checkpoint for the specified vehicle classes')
    p.add_argument('--retain-labels',nargs='+',type=int,choices=VEHICLES)
    p.add_argument('--publish',action='store_true')
    p.add_argument('--val',required=True,nargs='+')
    p.add_argument('--test',nargs='+',default=[],help='Score the frozen candidate after validation')
    args=p.parse_args()
    work=ROOT/'data/workspace';runs=work/'logs/runs'
    if args.publish and not args.test:p.error('Publication requires a separate test split')
    if bool(args.retain_model)!=bool(args.retain_labels):p.error('Specify both retained model and classes')
    if any(Path(n).name!=n or n in ('.','..') for n in [args.model,args.retain_model or args.model,*args.val,*args.test]):
        p.error('Expected run directory names')
    log=RunLogger(work,'drone_vehicle_heading_qualification',vars(args))
    try:
        torch.set_num_threads(2)
        model,checksum=checkpoint(runs/args.model)
        retained=None
        if args.retain_model:
            other,other_hash=checkpoint(runs/args.retain_model)
            model=ClassHeadings(model,other,args.retain_labels).eval()
            retained=dict(model=args.retain_model,sha256=other_hash,labels=sorted(set(args.retain_labels)))
        val,v,rig=receiver_crops(work,args.val,'val',model)
        def select(detector):
            selected={}
            for label in VEHICLES:
                sample=[r for r in val if r['label']==label]
                for cut in np.arange(.25,1.01,.05):
                    c=count(sample,round(float(cut),2),detector);n=c['estimated']
                    if n>=24 and n>=.2*c['matched'] and c['within_30']>=.80*n and c['reversed']<=.05*n:
                        selected[str(label)]=round(float(cut),2);break
            return selected
        thresholds=select('street')
        legacy=select('legacy')
        test,t=[],[]
        if args.test:
            test,t,other=receiver_crops(work,args.test,'test',model)
            if rig!=other:raise ValueError('Test calibration differs')
        def score(rows,limits,detector='street'):
            return {str(k):count([r for r in rows if r['label']==k],limits.get(str(k)),detector) for k in VEHICLES}
        report=dict(model=args.model,model_sha256=checksum,retained=retained,rig=rig,thresholds=thresholds,legacy_thresholds=legacy,
                    sources=dict(val=v,test=t),validation=score(val,thresholds),
                    legacy_validation=score(val,legacy,'legacy'),unfiltered_validation=score(val,{str(k):0 for k in VEHICLES}))
        if args.test:
            report.update(test=score(test,thresholds),legacy_test=score(test,legacy,'legacy'),
                          unfiltered_test=score(test,{str(k):0 for k in VEHICLES}))
        write_json(log.run_dir/'qualification.json',report)
        write_json(log.run_dir/'samples.json',dict(val=val,test=test))
        if args.publish:
            if not thresholds and not legacy:raise ValueError('No detector classes met the facing criteria')
            import onnxruntime as ort
            output=log.run_dir/'heading.onnx'
            images=torch.linspace(0,1,3*3*48*48).reshape(3,3,48,48)
            features=torch.tensor([[.6,0,1,0],[.1,1,0,0],[.3,0,0,1]],dtype=torch.float32)
            torch.onnx.export(model,(images,features),str(output),opset_version=17,
                              input_names=['image','features'],output_names=['vector'],
                              dynamic_axes={k:{0:'vehicles'} for k in ('image','features','vector')})
            raw=output.read_bytes()
            engine=ort.InferenceSession(raw,providers=['CPUExecutionProvider'])
            for n in (1,3):
                reference=model(images[:n],features[:n]).detach().numpy()
                estimate=engine.run(None,{'image':images[:n].numpy(),'features':features[:n].numpy()})[0]
                np.testing.assert_allclose(estimate,reference,atol=1e-5)
            registry=work/'models/drone_urban'
            with lock(registry/'campus.lock'):
                active=json.loads((registry/'campus_active.json').read_bytes())
                street=json.loads((registry/'campus_street_instances.json').read_bytes())
                if (any(r['street']!=street['run_id'] or r['source']!=active['sha256'] or
                        (legacy and r['legacy']!=MODEL_SHA256) for r in v+t) or rig!=active['calibration'] or
                    not set(map(int,thresholds))<=set(street['labels']) or not set(map(int,legacy))<={c[0] for c in CATEGORIES.values()}):
                    raise ValueError('Camera or detector changed since receiver evaluation')
                registered=registry/'campus_vehicle_facing.json'
                old=json.loads(registered.read_bytes()) if registered.exists() else {}
                if not set(old.get('thresholds',{}))<=set(thresholds) or not set(old.get('legacy_thresholds',{}))<=set(legacy):
                    raise ValueError('Requalify previously registered vehicle classes')
                pointer=dict(version=1,run_id=log.run_id,street_run=street['run_id'],source_sha256=active['sha256'],
                             sha256=hashlib.sha256(raw).hexdigest(),thresholds=thresholds,legacy_thresholds=legacy,legacy_sha256=MODEL_SHA256)
                log.finish('completed')
                write_json(registered,pointer)
        else:
            log.finish('completed')
        print(log.run_id,flush=True)
    except Exception as exc:
        log.finish('failed',str(exc));raise

if __name__=='__main__':
    main()

