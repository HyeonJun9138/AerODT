"""Transfer photographic segmentation features to the campus's six traffic classes."""

import random

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from torch.utils.data import ConcatDataset, Dataset
from torchvision.models.segmentation import LRASPP_MobileNet_V3_Large_Weights, lraspp_mobilenet_v3_large


# Background, person, passenger car, bird, bicycle, bus, van.
CAMPUS_IDS = (0, 1, 2, 3, 9, 12, 11)
VOC_IDS = (0, 15, 7, 3, 2, 6, 7)
SOURCE_SHA256 = "d234d4eae9d55d5f76de18b77cf0dc62c66fe5c5482758209d00f950c92bb280"


class TrafficAppearance(nn.Module):
    def __init__(self, pretrained=False):
        super().__init__()
        network = lraspp_mobilenet_v3_large(
            weights=LRASPP_MobileNet_V3_Large_Weights.COCO_WITH_VOC_LABELS_V1 if pretrained else None,
            weights_backbone=None, num_classes=21,
        )
        for key in ("low_classifier", "high_classifier"):
            source = getattr(network.classifier, key)
            head = nn.Conv2d(source.in_channels, len(CAMPUS_IDS), 1)
            with torch.no_grad():
                head.weight.copy_(source.weight[list(VOC_IDS)])
                head.bias.copy_(source.bias[list(VOC_IDS)])
            setattr(network.classifier, key, head)
        self.network = network
        self.register_buffer("center", torch.tensor([.485,.456,.406]).view(1,3,1,1))
        self.register_buffer("spread", torch.tensor([.229,.224,.225]).view(1,3,1,1))
        self.register_buffer("classes", torch.tensor(CAMPUS_IDS))
        self.register_buffer("thresholds", torch.full((len(CAMPUS_IDS),), 1.01))

    def forward(self, rgb):
        return self.network((rgb-self.center)/self.spread)["out"]

    def combine(self, rgb, scene_logits):
        probability, choice = self(rgb).softmax(1).max(1,keepdim=True)
        label = self.classes[choice]
        active = (choice != 0) & (probability >= self.thresholds[choice])
        # Keep the optical depth and uncertainty heads independent. Calibrate the
        # winning logit against all other classes without changing their relative odds.
        selected = torch.zeros_like(scene_logits).scatter(1,label,1).bool()
        other = torch.logsumexp(scene_logits.masked_fill(selected,-10000),dim=1,keepdim=True)
        proposed = other + torch.logit(probability.clamp(.0001,.9999))
        return torch.where(active & selected,torch.maximum(scene_logits,proposed),scene_logits)


class TrafficCrops(Dataset):
    """Draw full lenses and labelled detail crops from training blocks only."""
    def __init__(self, frames, count, size=320, extra=None):
        sources = [frames] if extra is None else [frames,extra]
        if any(row["split"] != "train" for source in sources for row in source.rows):
            raise ValueError("Only training blocks can be sampled for fitting")
        if extra is not None:
            frames = ConcatDataset(sources)
        self.frames, self.count, self.size = frames, count, size
        self.lookup = torch.zeros(13, dtype=torch.long)
        self.lookup[list(CAMPUS_IDS)] = torch.arange(len(CAMPUS_IDS))
        self.pools = {k: [] for k in CAMPUS_IDS[1:]}
        for i in range(len(frames)):
            label = frames[i][3].numpy()
            counts = np.bincount(label.ravel(), minlength=13)
            for k, pool in self.pools.items():
                if counts[k] >= 12:
                    pool.append(i)
        self.pools = {k: pool for k,pool in self.pools.items() if pool}

    def __len__(self):
        return self.count

    def __getitem__(self, i):
        k = random.choice(list(self.pools)) if self.pools and random.random()<.72 else None
        index = random.choice(self.pools[k]) if k else random.randrange(len(self.frames))
        rgb, _, _, label, code, _ = self.frames[index]
        side = label.shape[-1]
        if k and random.random()<.78:
            pixels = (label==k).nonzero()
            y,x = pixels[random.randrange(len(pixels))].tolist()
            edge = random.randint(max(64,side//3),side)
            left = max(0,min(side-edge,x-round(random.uniform(.22,.78)*edge)))
            top = max(0,min(side-edge,y-round(random.uniform(.22,.78)*edge)))
            rgb,label,code = (v[...,top:top+edge,left:left+edge] for v in (rgb,label,code))
        target = self.lookup[label.long()].masked_fill(code==0,255)
        rgb = F.interpolate(rgb[None].float(),size=(self.size,self.size),mode="bilinear",align_corners=False)[0]/255
        target = F.interpolate(target[None,None].float(),size=(self.size,self.size),mode="nearest")[0,0].long()
        if random.random()<.5:
            rgb,target = rgb.flip((-1,)),target.flip((-1,))
        rgb = (rgb*random.uniform(.80,1.16)+random.uniform(-.035,.035)).clamp(0,1)
        return rgb,target


@torch.inference_mode()
def confusion_by_score(scene, appearance, loader, device):
    bins = np.zeros((len(CAMPUS_IDS),101,13,13),np.int64)
    for rgb,pose,lens,label,code,_ in loader:
        rgb = rgb.to(device).float()/255
        parent = scene(rgb,pose.to(device),lens.to(device))[0].argmax(1)
        prob,ids = appearance(rgb).softmax(1).max(1)
        bucket = ((ids*101+(prob*100).long())*13+label.to(device).long())*13+parent
        values = bucket.cpu().numpy()[code.numpy()>0]
        bins += np.bincount(values,minlength=bins.size).reshape(bins.shape)
    return bins


def choose_thresholds(bins, route_bins=None, route_incumbent=None):
    """Fit each class cut on validation only. Reject additions that mostly paint background."""
    selected = [101]*len(CAMPUS_IDS)
    base = bins.sum(axis=(0,1))
    current = base.copy()
    route_base = route_bins.sum(axis=(0,1)) if route_bins is not None else None
    route_current = route_base.copy() if route_base is not None else None

    def iou(matrix):
        tp = matrix.diagonal()
        return tp/np.maximum(1,matrix.sum(1)+matrix.sum(0)-tp)

    route_floor = iou(np.asarray(route_incumbent))-.002 if route_incumbent is not None else None
    for j,label in enumerate(CAMPUS_IDS[1:],1):
        before = iou(current)
        best_score = before[label]
        best_matrix = current
        best_route = route_current
        cumulative = np.cumsum(bins[j,::-1],axis=0)[::-1]
        route_cumulative = np.cumsum(route_bins[j,::-1],axis=0)[::-1] if route_bins is not None else None
        for cut in range(55,100,2):
            moved = cumulative[cut].copy()
            moved[:,label] = 0
            changed = moved.sum()
            if changed < 12 or moved[label].sum() < .55*changed:
                continue
            candidate = current-moved
            candidate[:,label] += moved.sum(axis=1)
            scores = iou(candidate)
            route_candidate = None
            if route_cumulative is not None:
                route_moved = route_cumulative[cut]
                route_candidate = route_current-route_moved
                route_candidate[:,label] += route_moved.sum(axis=1)
                # Classes still to be selected may be supplied by the previous expert.
                # Protect the active class here and verify all classes on the final candidate below.
                if np.any(iou(route_candidate) < iou(route_base)-.002):
                    continue
                if route_floor is not None and iou(route_candidate)[label] < route_floor[label]:
                    continue
            if (scores[label]>best_score and scores[label]>=before[label]+.002
                    and np.all(scores>=iou(base)-.002)):
                best_score,best_matrix,best_route,selected[j] = scores[label],candidate,route_candidate,cut
        current,route_current = best_matrix,best_route
    route_retained = route_floor is None or np.all(iou(route_current)>=route_floor)
    return [v/100 for v in selected],iou(base),iou(current),bool(route_retained)
