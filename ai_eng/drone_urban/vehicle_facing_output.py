"""Decode camera-relative front direction for one registered detector's image boxes."""
import numpy as np

from .vehicle_heading import VEHICLES, upright_crop


def vehicle_facings(rgb, rows, rig, attitude, thresholds, infer):
    side = len(rgb)//2
    images,features,indices,bearings = [],[],[],[]
    for i,row in enumerate(rows):
        cam,label,_,l,t,r,b = row[:7]
        if str(label) not in thresholds or label not in VEHICLES:
            continue
        y,x=divmod(cam,2)
        crop=upright_crop(rgb[y*side:(y+1)*side,x*side:(x+1)*side],np.array([l,t,r,b])/640,
                          rig['mounts'][cam],rig['hfov_deg'],attitude[1],attitude[2])
        if crop is None:
            continue
        patch,bearing,depression=crop
        images.append(patch);bearings.append(bearing);indices.append(i)
        features.append([depression,*(int(label==k) for k in VEHICLES)])
    if not images:
        return []
    patches=np.stack(images).transpose(0,3,1,2).astype(np.float32)/255
    vectors=infer(patches,np.array(features,dtype=np.float32))
    result=[]
    for i,bearing,(forward,right) in zip(indices,bearings,vectors):
        magnitude=float(np.hypot(forward,right))
        if np.isfinite(magnitude) and magnitude>=thresholds[str(rows[i][1])]:
            body_deg=float(np.rad2deg(bearing+np.arctan2(right,forward)))%360
            result.append([i,round(body_deg,2),round(min(1,magnitude),3)])
    return result

