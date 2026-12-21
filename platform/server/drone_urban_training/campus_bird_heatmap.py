"""Train on native bird-centred and background patches and score complete, unseen lenses."""
import argparse
import hashlib
import json
import math

import cv2
import numpy as np
import torch
from PIL import Image

from intelligence.training.drone_urban.bird_heatmap import BirdHeatmap, bird_components, bird_loss
from intelligence.training.drone_urban.campus_capture import native_bird_instances,unpack_truth, verify_dataset
from .__main__ import ROOT, RunLogger, write_json
from .street_instances import dataset_path

SIDE = 1024
PATCH = 256
STRIDE = 4
LEVELS = (.25,.40,.55,.70,.82,.87,.92,.96)


def birds_in_lens(packed, camera):
    code, classes, identities = packed
    size = code.shape[0]//2
    row,col = divmod(camera,2)
    region = np.s_[row*size:(row+1)*size,col*size:(col+1)*size]
    mask = (classes[region]==3)&(code[region]>0)&(code[region]<4094)&(identities[region]>0)
    birds = []
    for idx in np.unique(identities[region][mask]):
        visible = mask & (identities[region]==idx)
        y,x = np.nonzero(visible)
        distance = float(np.median(np.expm1(code[region][visible].astype(float)*math.log(129)/4094)))
        birds.append((np.stack([x+.5,y+.5],axis=1)/size, distance))
    return birds


def bird_truth(stem,row):
    if not row.get("native_bird_labels"):
        with Image.open(stem.with_suffix(".png")) as image:
            packed=unpack_truth(image.convert("RGB"))
        return [birds_in_lens(packed,camera) for camera in range(4)],packed[0].shape[0]//2
    labels=native_bird_instances(stem.with_suffix(".birds.json"))
    return [[(uv,float(np.median(depth))) for uv,depth in lens.values()] for lens in labels],2048


def range_grid(birds,side=SIDE,truth_side=None):
    output_side=side//STRIDE
    # Each labelled sample covers a pixel of the original truth raster. At native
    # resolution, isolated scatter points would turn the interior of a bird into background.
    grid_side=min(output_side,truth_side) if truth_side else output_side
    grid = np.zeros((grid_side,grid_side),np.float32)
    for points,distance in birds:
        px,py = (points*grid_side).astype(int).T
        grid[py,px] = distance
    if grid_side==output_side:
        return grid
    return cv2.resize(grid,(output_side,output_side),interpolation=cv2.INTER_NEAREST_EXACT)


def patches_at(image,grid,locations):
    for offset in locations:
        x,y = np.clip(offset,0,image.shape[0]-PATCH).astype(int)//STRIDE
        yield (image[y*STRIDE:y*STRIDE+PATCH,x*STRIDE:x*STRIDE+PATCH].copy(),
               grid[y:y+PATCH//STRIDE,x:x+PATCH//STRIDE].copy())


def training_patches(image,birds,rng,truth_side):
    side=image.shape[0]
    locations = [rng.integers(0,side-PATCH+1,2) for _ in range(2)]
    for points,_ in birds:
        centre = points.mean(axis=0)*side
        for _ in range(4):
            locations.append(centre-rng.uniform(32,PATCH-32,2))
    yield from patches_at(image,range_grid(birds,side,truth_side),locations)


def collect(work, sets, rig, rng, hard_negatives,side=SIDE):
    samples = {"train":[],"val":[],"test":[]}
    mining = []
    records = []
    for name,splits in sets:
        folder = dataset_path(work,name)
        frames = json.loads((folder/"frames.json").read_bytes())
        checksum = verify_dataset(folder,frames)
        if json.loads((folder/"campus_capture.json").read_bytes())["calibration"] != rig:
            raise ValueError("Different lens calibration")
        chosen = [row for row in frames if row["split"] in splits and row["native"]]
        for i,row in enumerate(chosen):
            stem = folder/"frames"/row["stem"]
            rgb = cv2.imread(str(stem.with_suffix(".native.jpg")),cv2.IMREAD_COLOR)
            if rgb is None or rgb.shape[:2] != (4096,4096):
                raise ValueError("Expected four native 2048-pixel lenses")
            labels,truth_side=bird_truth(stem,row)
            for camera in range(4):
                y,x = divmod(camera,2)
                tile = rgb[y*2048:(y+1)*2048,x*2048:(x+1)*2048]
                if side!=tile.shape[0]:
                    tile=cv2.resize(tile,(side,side),interpolation=cv2.INTER_AREA)
                image = cv2.cvtColor(tile,cv2.COLOR_BGR2RGB)
                truth = labels[camera]
                if row["split"]=="train":
                    samples["train"].extend(training_patches(image,truth,rng,truth_side))
                    if hard_negatives and i%2==0 and camera==(i//2)%4:
                        mining.append((image,truth,truth_side))
                else:
                    samples[row["split"]].append((image,truth))
        records.append(dict(dataset=name,sha256=checksum,blocks=sorted({r["block"] for r in chosen}),
                            exposures=len(chosen),splits=sorted(splits)))
    if not all(samples.values()):
        raise ValueError("Training, validation and test lenses are required")
    return samples,records,mining


def inputs(images, device):
    return torch.from_numpy(np.stack(images)).to(device).permute(0,3,1,2).float()/255


def export_heatmap(model,image,directory):
    """Verify the graph on a full recorded lens before recording its digest."""
    import onnxruntime as ort
    model = model.cpu().eval()
    rgb = inputs([image],"cpu")
    graph = directory/"bird_heatmap.onnx"
    with torch.inference_mode():
        expected = model(rgb).numpy()
        torch.onnx.export(model,rgb,str(graph),opset_version=17,input_names=["rgb"],
                          output_names=["foreground_logit_log_range"])
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(graph),sess_options=options,providers=["CPUExecutionProvider"])
    actual = session.run(None,{"rgb":rgb.numpy()})[0]
    np.testing.assert_allclose(actual,expected,rtol=.002,atol=.002)
    return dict(file=graph.name,sha256=hashlib.sha256(graph.read_bytes()).hexdigest(),
                max_abs_difference=float(np.max(np.abs(actual-expected))))


def count_matches(prediction, birds):
    used = set()
    errors = []
    for u,v,_,distance in prediction:
        matches = [(float(np.square(points-[u,v]).sum(axis=1).min()),i)
                   for i,(points,_) in enumerate(birds) if i not in used]
        if matches:
            residual,index = min(matches)
            if residual <= (4/SIDE)**2:
                used.add(index)
                errors.append(abs(distance-birds[index][1]))
    return len(used), len(prediction)-len(used), len(birds)-len(used), errors


@torch.inference_mode()
def mine_background(model,lenses,device):
    model.eval()
    examples = []
    for image,truth,truth_side in lenses:
        side=image.shape[0]
        output = model(inputs([image],device))[0]
        proposals = bird_components(output[0].sigmoid().cpu().numpy(),output[1].cpu().numpy(),.45)
        centres = []
        for u,v,_,_ in proposals:
            centre = np.array([u,v])*side
            if any(np.min(np.linalg.norm(points*side-centre,axis=1))<12*side/SIDE for points,_ in truth):
                continue
            if any(np.linalg.norm(c-centre)<PATCH/2 for c in centres):
                continue
            centres.append(centre)
            if len(centres)==3:
                break
        examples.extend(patches_at(image,range_grid(truth,side,truth_side),[c-PATCH/2 for c in centres]))
    return examples


@torch.inference_mode()
def evaluate(model,rows,device,levels):
    model.eval()
    counts = {level:np.zeros(3,int) for level in levels}
    errors = {level:[] for level in levels}
    batch_size=max(1,4*SIDE**2//rows[0][0].shape[0]**2)
    for start in range(0,len(rows),batch_size):
        batch = rows[start:start+batch_size]
        maps = model(inputs([image for image,_ in batch],device))
        probabilities = maps[:,0].sigmoid().cpu().numpy()
        ranges = maps[:,1].cpu().numpy()
        for probability,log_range,(_,truth) in zip(probabilities,ranges,batch):
            for level in levels:
                tp,fp,fn,errs = count_matches(bird_components(probability,log_range,level),truth)
                counts[level] += [tp,fp,fn]
                errors[level].extend(errs)
    results = {}
    for level,(tp,fp,fn) in counts.items():
        results[level] = dict(tp=int(tp),fp=int(fp),fn=int(fn),precision=float(tp/max(1,tp+fp)),
                              recall=float(tp/max(1,tp+fn)),f1=float(2*tp/max(1,2*tp+fp+fn)),
                              range_mae_m=float(np.mean(errors[level])) if errors[level] else None)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train",nargs="+",required=True)
    parser.add_argument("--held-out",required=True)
    parser.add_argument("--test-set",nargs="+",help="Reserve separate captures for the final whole-lens test")
    parser.add_argument("--background",required=True)
    parser.add_argument("--epochs",type=int,default=20)
    parser.add_argument("--input-side",type=int,choices=(1024,2048),default=SIDE,
                        help="Pixels per complete fisheye lens during training and evaluation")
    parser.add_argument("--hard-negatives",action="store_true",help="Resample false detections on training lenses")
    parser.add_argument("--rotate-patches",action="store_true",help="Train on rotated lens patches with the same radial distance")
    args = parser.parse_args()
    if args.epochs<1:
        parser.error("Choose at least one epoch")
    work = ROOT/"data/workspace"
    log = RunLogger(work,"drone_native_bird_heatmap",vars(args))
    print(log.run_id,flush=True)
    try:
        torch.set_num_threads(4)
        torch.manual_seed(7403)
        rng = np.random.default_rng(7403)
        device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        rig = json.loads((work/"models/drone_urban/campus_active.json").read_bytes())["calibration"]
        if args.test_set and set(args.test_set)&set([*args.train,args.held_out,args.background]):
            raise ValueError("Independent test captures must be separate from training and validation sources")
        sets = [(n,{"train"}) for n in args.train]
        if args.test_set:
            sets.extend([(args.held_out,{"val"}),(args.background,{"train","val"})])
            sets.extend((name,{"test"}) for name in args.test_set)
        else:
            sets.extend([(args.held_out,{"val","test"}),(args.background,{"train","val","test"})])
        samples,sources,mining = collect(work,sets,rig,rng,args.hard_negatives,args.input_side)
        model = BirdHeatmap().to(device)
        optimizer = torch.optim.AdamW(model.parameters(),lr=.0007)
        schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer,args.epochs,eta_min=.00006)
        patches = samples["train"]
        difficult = []
        checkpoint = log.run_dir/"bird_heatmap.pt"
        best = None
        for epoch in range(1,args.epochs+1):
            if mining and epoch in (5,10,15):
                difficult = mine_background(model,mining,device)
                log.log("mining","Training-only false foreground patches",data=dict(epoch=epoch,patches=len(difficult)))
            population = patches+difficult
            weights = np.array([4 if mask.any() else 1 for _,mask in patches]+[4]*len(difficult),float)
            model.train()
            for indices in rng.choice(len(population),(50,24),p=weights/weights.sum()):
                images,masks = zip(*(population[i] for i in indices))
                rgb,target = inputs(images,device),torch.from_numpy(np.stack(masks)).to(device)
                if rng.random()<.5:
                    rgb,target = rgb.flip((-1,)),target.flip((-1,))
                if args.rotate_patches:
                    turns = int(rng.integers(4))
                    rgb,target = torch.rot90(rgb,turns,(-2,-1)),torch.rot90(target,turns,(-2,-1))
                rgb = (rgb*float(rng.uniform(.8,1.2))).clamp_(0,1)
                optimizer.zero_grad(set_to_none=True)
                loss = bird_loss(model(rgb),target)
                loss.backward()
                optimizer.step()
            schedule.step()
            validation = evaluate(model,samples["val"],device,LEVELS)
            for threshold,metrics in validation.items():
                rank = (metrics["precision"]>=.85 and metrics["tp"]>=3,metrics["f1"])
                if best is None or rank>best[0]:
                    best = (rank,epoch,threshold,metrics)
                    torch.save(model.state_dict(),checkpoint)
            log.log("epoch","Full lens bird validation",data=dict(epoch=epoch,validation=validation))
            print(epoch,best[1:],flush=True)
        _,epoch,threshold,validation = best
        model.load_state_dict(torch.load(checkpoint,map_location=device,weights_only=True))
        test = evaluate(model,samples["test"],device,[threshold])[threshold]
        graph = export_heatmap(model,samples["val"][0][0],log.run_dir)
        report = dict(sources=sources,rig=rig,input_side=args.input_side,train_patch=PATCH,training_patches=len(patches),
                      validation_lenses=len(samples["val"]),test_lenses=len(samples["test"]),threshold=threshold,
                      epoch=epoch,validation=validation,test=test,evaluation_radius_input_pixels=4*args.input_side/SIDE,graph=graph)
        write_json(log.run_dir/"evaluation.json",report)
        log.finish("completed")
        print(log.run_id,test,flush=True)
    except BaseException as exc:
        log.finish("failed",str(exc))
        raise


if __name__=="__main__":
    main()
