"""Recover thin street-lamp silhouettes from a calibrated fisheye RGB image."""
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F


def convolutions(channels, width):
    return nn.Sequential(nn.Conv2d(channels, width, 3, padding=1), nn.BatchNorm2d(width), nn.ReLU(),
                         nn.Conv2d(width, width, 3, padding=1), nn.BatchNorm2d(width), nn.ReLU())


class LampPixels(nn.Module):
    """Full-resolution edges plus context from progressively wider fields of view."""
    def __init__(self, with_range=True):
        super().__init__()
        self.edge = convolutions(3, 12)
        self.middle = convolutions(12, 20)
        self.context = convolutions(20, 32)
        self.wide = convolutions(32, 40)
        self.decode = convolutions(72, 24)
        self.shape = convolutions(44, 16)
        self.output = nn.Sequential(convolutions(28, 12), nn.Conv2d(12, 2 if with_range else 1, 1))

    def forward(self, rgb):
        edge = self.edge(rgb)
        middle = self.middle(F.max_pool2d(edge, 2))
        context = self.context(F.max_pool2d(middle, 2))
        wide = self.wide(F.max_pool2d(context, 2))
        def join(coarse, fine):
            return torch.cat((F.interpolate(coarse, size=fine.shape[-2:], mode="bilinear",
                                            align_corners=False), fine), dim=1)
        shape = self.shape(join(self.decode(join(wide, context)), middle))
        return self.output(join(shape, edge))


def crop_batch(samples, positive_lenses, rng, batch, size, mistakes=()):
    images, masks, ranges = [], [], []
    for i in range(batch):
        focused = i < batch * .65
        hard_negative = len(mistakes) > 0 and not focused and i < batch*.90
        if hard_negative:
            index, point = mistakes[rng.integers(len(mistakes))]
        else:
            index = rng.choice(positive_lenses) if focused else rng.integers(len(samples))
        rgb, mask, pixels, depth = samples[index]
        if focused or hard_negative:
            y, x = divmod(int(rng.choice(pixels)) if focused else point, mask.shape[1])
            y = int(np.clip(y - rng.integers(size//5, 4*size//5), 0, mask.shape[0]-size))
            x = int(np.clip(x - rng.integers(size//5, 4*size//5), 0, mask.shape[1]-size))
        else:
            y, x = (rng.integers(dim-size+1) for dim in mask.shape)
        im, label = rgb[y:y+size, x:x+size], mask[y:y+size, x:x+size]
        distance = depth[y:y+size, x:x+size]
        if rng.random() < .5:
            im, label, distance = im[:, ::-1], label[:, ::-1], distance[:, ::-1]
        images.append(im)
        masks.append(label)
        ranges.append(distance)
    return (torch.from_numpy(np.stack(images)).permute(0, 3, 1, 2), torch.from_numpy(np.stack(masks)),
            torch.from_numpy(np.stack(ranges).astype(np.int32)))


def loss_for_lamps(logits, target):
    probability = logits.sigmoid()
    cross_entropy = F.binary_cross_entropy_with_logits(logits, target, reduction="none")
    positive = (cross_entropy * (1-probability).square() * target).sum() / target.sum().clamp_min(1)
    # Background lines on facades and on the road compete with thin poles.
    negative = F.adaptive_max_pool2d(cross_entropy * probability.square() * (1-target), (8, 8)).mean()
    return positive + negative


@torch.inference_mode()
def predict_lamps(network, images, device):
    rgb = torch.from_numpy(np.stack(images)).permute(0, 3, 1, 2).to(device).float()/255
    result = network(rgb).sigmoid().cpu().numpy()
    return result[:, 0], result[:, 1] if result.shape[1] == 2 else None
