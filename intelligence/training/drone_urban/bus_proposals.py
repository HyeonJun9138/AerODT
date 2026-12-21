"""Recover vehicle-shaped regions that have weak class scores in a fisheye lens."""
import numpy as np
from PIL import Image

from .street_range_geometry import forest_value


def box_iou(a, b):
    left, top = max(a[0], b[0]), max(a[1], b[1])
    area = max(0, min(a[2], b[2])-left)*max(0, min(a[3], b[3])-top)
    return area/max(1e-9, (a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-area)


def bus_regions(image, cam, output, corners, accepted):
    # COCO car, bus, train and truck responses compete on long foreshortened bodies.
    return optical_regions(image, cam, output, corners, accepted, (7,10,11,12), (2,11,12), .025, 7)


def person_regions(image, cam, output, corners, accepted):
    # Small, foreshortened pedestrians can have a low person score even when
    # the detector has located their outline. Keep cyclist boxes available.
    return optical_regions(image, cam, output, corners, accepted, (5,), (1,), .012, 3)


def original_box(box, turns):
    """Undo PIL's counterclockwise quarter turns in square 0..640 corner coordinates."""
    left, top, right, bottom = box
    for _ in range(turns):
        left, top, right, bottom = 640-bottom, left, 640-top, right
    return [left, top, right, bottom]


def pedestrian_views(detector, image, cam, first, accepted, rotate_down, corners=None):
    for bounds, features, category in person_regions(image,cam,first,corners or detector.corners,accepted):
        yield bounds, np.append(features,0) if rotate_down else features, category
    if not rotate_down or cam!=1:
        return
    rotations=(Image.Transpose.ROTATE_90,Image.Transpose.ROTATE_180,Image.Transpose.ROTATE_270)
    for turns,rotation in enumerate(rotations,1):
        output=detector.predict_lens(image.transpose(rotation))
        rotated_corners=detector.proposal_corners(output) if corners else detector.corners
        def bounds_in_source(values,index):
            return original_box(rotated_corners(values,index),turns)
        for bounds, features, category in person_regions(image,cam,output,bounds_in_source,accepted):
            yield bounds, np.append(features,turns), category


def optical_regions(image, cam, output, corners, accepted, channels, labels, floor, min_side):
    scores = output[:, channels]
    strength = output[:, 4]*scores.max(axis=1)
    indices = np.flatnonzero(strength >= floor)
    excluded = [r[3:7] for r in accepted if r[0] == cam and r[1] in labels]
    picked = []
    for i in indices[np.argsort(-strength[indices])]:
        bounds = corners(output, i)
        l,t,r,b = bounds
        if min(r-l, b-t) < min_side or any(box_iou(bounds, box) > .35 for box in excluded):
            continue
        if any(box_iou(bounds, box) > .55 for box in picked):
            continue
        picked.append(bounds)
        # Statistics from the actual RGB proposal; no simulator pose or actor identity.
        size = image.width
        patch = image.resize((16, 12), Image.Resampling.BILINEAR,
                             box=tuple(x*size/640 for x in bounds))
        rgb = np.asarray(patch, dtype=np.float32)/255
        cells = rgb.reshape(3,4,4,4,3).mean(axis=(1,3))
        features = [cam, (l+r)/1280, (t+b)/1280, (r-l)/640, (b-t)/640,
                    np.log((r-l)/(b-t)), output[i,4], *scores[i], output[i,5:].max(),
                    *cells.ravel(), *rgb.std(axis=(0,1))]
        yield bounds, np.asarray(features, dtype=np.float32), int(np.argmax(output[i,5:]))
        if len(picked) == 16:
            break


def recover_buses(image, cam, output, corners, accepted, model):
    return score_regions(bus_regions(image,cam,output,corners,accepted),cam,12,model)


def same_proposal(a,b,turn_a=None,turn_b=None):
    if box_iou(a,b)>.35:return True
    if turn_a==turn_b:return False
    # A rotated detector sometimes encloses just the torso within its full-body
    # box from another turn. Adjacent pedestrians in the same view stay separate.
    w,h=a[2]-a[0],a[3]-a[1]
    u,v=b[2]-b[0],b[3]-b[1]
    intersection=max(0,min(a[2],b[2])-max(a[0],b[0]))*max(0,min(a[3],b[3])-max(a[1],b[1]))
    return (intersection>=.92*min(w*h,u*v) and
            abs(a[0]+a[2]-b[0]-b[2])<=.76*max(w,u) and abs(a[1]+a[3]-b[1]-b[3])<=.76*max(h,v))


def score_regions(regions, cam, label, model):
    supplements = []
    for bounds, features, _ in regions:
        score = float(forest_value(model["trees"], features)[0])
        if score >= model["threshold"]:
            turn=int(features[-1]) if label==1 and model.get("rotate_down") else None
            supplements.append((score,bounds,turn))
    boxes = []
    for candidate in sorted(supplements, key=lambda r: -round(255*r[0])):
        if not any(same_proposal(candidate[1],other[1],candidate[2],other[2]) for other in boxes):
            boxes.append(candidate)
    return [[cam,label,round(255*q),*bounds] for q,bounds,_ in boxes]
