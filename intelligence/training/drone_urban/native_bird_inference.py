"""Inference on original RGB lenses using verified ONNX bird candidates."""
import hashlib
import json

import cv2
import numpy as np


def bird_components(probability, log_range, threshold):
    """One peak per connected foreground island, in normalized lens coordinates."""
    count, regions, bounds, _ = cv2.connectedComponentsWithStats(
        (probability >= threshold).astype(np.uint8), connectivity=8)
    rows = []
    height, width = probability.shape
    for label in range(1,count):
        x,y,w,h,_ = bounds[label]
        part = np.s_[y:y+h,x:x+w]
        inside = regions[part] == label
        scores = np.where(inside,probability[part],-1)
        dy,dx = np.unravel_index(scores.argmax(), scores.shape)
        distance = float(np.exp(np.clip(np.median(log_range[part][inside]),-2,5)))
        rows.append(((x+dx+.5)/width, (y+dy+.5)/height, float(scores[dy,dx]), distance))
    return sorted(rows,key=lambda row:-row[2])


class NativeBirdHeatmap:
    """Use the verified graph and validation threshold on four original RGB lenses."""
    def __init__(self,folder,rig,session_factory):
        report=json.loads((folder/"evaluation.json").read_bytes())
        if (json.loads((folder/"manifest.json").read_bytes())["status"]!="completed" or report["rig"]!=rig
                or report["input_side"] not in (1024,2048)):
            raise ValueError("Expected a completed native bird model for this lens calibration")
        data=(folder/"bird_heatmap.onnx").read_bytes()
        self.sha256=hashlib.sha256(data).hexdigest()
        if self.sha256!=report["graph"]["sha256"]:
            raise ValueError("Native bird graph checksum mismatch")
        self.side=report["input_side"]
        self.threshold=report["threshold"]
        self.engine=session_factory(data)
        if self.engine.get_inputs()[0].shape!=[1,3,self.side,self.side]:
            raise ValueError("Native bird graph resolution differs from its evaluation")

    def lens_maps(self,bgr):
        if bgr.shape!=(2048,2048,3):
            raise ValueError("Expected one original 2048-pixel bird camera")
        if self.side!=2048:
            bgr=cv2.resize(bgr,(self.side,self.side),interpolation=cv2.INTER_AREA)
        rgb=np.ascontiguousarray(bgr[:,:,::-1].transpose(2,0,1)[None],dtype=np.float32)/255
        logits,ranges=self.engine.run(None,{"rgb":rgb})[0][0]
        return 1/(1+np.exp(-np.clip(logits,-80,80))),ranges

    def predict_lens(self,tile):
        return bird_components(*self.lens_maps(tile),self.threshold)

    def predict(self,filename):
        atlas=cv2.imread(str(filename),cv2.IMREAD_COLOR)
        if atlas is None or atlas.shape!=(4096,4096,3):
            raise ValueError("Expected four original RGB bird cameras")
        return self.predict_atlas(atlas)

    def predict_atlas(self,atlas):
        if atlas.shape!=(4096,4096,3):raise ValueError("Expected four original RGB bird cameras")
        observations=[]
        for cam in range(4):
            y,x=divmod(cam,2)
            for u,v,q,d in self.predict_lens(atlas[y*2048:(y+1)*2048,x*2048:(x+1)*2048]):
                observations.append(dict(cam=cam,u=u,v=v,q=q,range=d))
        return observations


PATCH=96
FLOOR=.25
MAX_PEAKS=80


def patch_at(bgr,u,v):
    # Replicate the nearest RGB pixels at the image edge, like the evaluation crops.
    xy=(float(u*bgr.shape[1]-.5),float(v*bgr.shape[0]-.5))
    return cv2.cvtColor(cv2.getRectSubPix(bgr,(PATCH,PATCH),xy),cv2.COLOR_BGR2RGB)


def candidate_peaks(probability,ranges,base_threshold):
    native=bird_components(probability,ranges,base_threshold)
    weak=bird_components(probability,ranges,FLOOR)[:MAX_PEAKS]
    # Retain distinct high-confidence islands even if a low-confidence bridge joins them.
    return native+[p for p in weak if all(np.hypot(p[0]-q[0],p[1]-q[1])>4/2048 for q in native)]


def patch_inputs(peaks):
    return np.asarray([[p[2],np.log(max(.1,p[3]))] for p in peaks],np.float32)


def refine_rows(peaks,output,base_threshold,cut):
    result=[]
    for peak,(logit,residual) in zip(peaks,output):
        u,v,prior,distance=peak
        score=float(1/(1+np.exp(-np.clip(logit,-80,80))))
        if prior>=base_threshold:
            result.append(peak)
        elif score>=cut:
            result.append((u,v,score,float(distance*np.exp(np.clip(residual,-.8,.8)))))
    return sorted(result,key=lambda row:-row[2])


def load_bird_candidate(directory,run,rig,session_factory):
    folder=directory(run)
    report=json.loads((folder/"evaluation.json").read_bytes())
    if "proposal_run" not in report:return NativeBirdHeatmap(folder,rig,session_factory)
    return NativeBirdPatch(directory,folder,rig,report,session_factory)


class NativeBirdPatch(NativeBirdHeatmap):
    def __init__(self,directory,folder,rig,report,session_factory):
        super().__init__(directory(report["proposal_run"]),rig,session_factory)
        data=(folder/"bird_patch.onnx").read_bytes()
        if (report["rig"]!=rig or report["proposal_sha256"]!=self.sha256 or report["patch"]!=PATCH or
                report["proposal_floor"]!=FLOOR or report["max_peaks"]!=MAX_PEAKS or
                json.loads((folder/"manifest.json").read_bytes())["status"]!="completed" or
                hashlib.sha256(data).hexdigest()!=report["sha256"]):
            raise ValueError("Native patch classifier and whole-lens detector do not match")
        self.patch_engine=session_factory(data)
        self.patch_threshold=report["threshold"]

    def predict_lens(self,tile):
        peaks=candidate_peaks(*self.lens_maps(tile),self.threshold)
        result=[]
        for i in range(0,len(peaks),64):
            rows=peaks[i:i+64]
            patches=np.stack([patch_at(tile,u,v) for u,v,_,_ in rows]).transpose(0,3,1,2)
            output=self.patch_engine.run(None,{"rgb":np.ascontiguousarray(patches,dtype=np.float32)/255,
                                               "proposal":patch_inputs(rows)})[0]
            result.extend(refine_rows(rows,output,self.threshold,self.patch_threshold))
        return sorted(result,key=lambda p:-p[2])
