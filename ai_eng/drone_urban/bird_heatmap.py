"""Locate small birds on a complete fisheye image with a fully convolutional network."""
from .native_bird_inference import bird_components
import torch
from torch import nn
from torch.nn import functional as F
from torchvision.models import MobileNet_V3_Small_Weights, mobilenet_v3_small


class BirdHeatmap(nn.Module):
    """Return a foreground logit and log radial distance at quarter resolution."""

    def __init__(self):
        super().__init__()
        features = mobilenet_v3_small(weights=MobileNet_V3_Small_Weights.IMAGENET1K_V1).features
        self.fine = features[:2]
        self.medium = features[2:4]
        self.context = features[4:7]
        self.head = nn.Sequential(nn.Conv2d(16+24+40, 32, 3, padding=1, bias=False),
                                  nn.BatchNorm2d(32), nn.ReLU(), nn.Conv2d(32, 2, 1))
        nn.init.constant_(self.head[-1].bias[0], -4)
        self.register_buffer("mean", torch.tensor([.485,.456,.406]).view(1,3,1,1))
        self.register_buffer("std", torch.tensor([.229,.224,.225]).view(1,3,1,1))

    def forward(self, rgb):
        fine = self.fine((rgb-self.mean)/self.std)
        medium = self.medium(fine)
        context = self.context(medium)
        maps = [F.interpolate(x, size=fine.shape[-2:], mode="bilinear", align_corners=False)
                for x in (medium,context)]
        return self.head(torch.cat([fine,*maps],dim=1))


class BirdPatchClassifier(nn.Module):
    """Check a full-resolution RGB crop and refine the proposal's radial distance."""
    def __init__(self):
        super().__init__()
        self.features=mobilenet_v3_small(weights=MobileNet_V3_Small_Weights.IMAGENET1K_V1).features[:7]
        self.head=nn.Sequential(nn.Linear(40*4+2,64),nn.ReLU(),nn.Dropout(.12),nn.Linear(64,2))
        self.register_buffer("mean",torch.tensor([.485,.456,.406]).view(1,3,1,1))
        self.register_buffer("std",torch.tensor([.229,.224,.225]).view(1,3,1,1))

    def forward(self,rgb,proposal):
        image=self.features((rgb-self.mean)/self.std)
        pooled=F.adaptive_avg_pool2d(image,(2,2)).flatten(1)
        return self.head(torch.cat((pooled,proposal),dim=1))


def bird_loss(output, target):
    logit, distance = output.float().unbind(dim=1)
    visible = target > 0
    prob = logit.sigmoid()
    # Sparse foreground must retain its gradient even in a mostly empty lens.
    weights = torch.where(visible, (1-prob).square(), prob.square())
    classify = F.binary_cross_entropy_with_logits(logit, visible.float(), reduction="none")
    loss = (classify*weights).sum()/visible.sum().clamp_min(16)
    if visible.any():
        loss = loss + .35*F.smooth_l1_loss(distance[visible], target[visible].log())
    return loss
