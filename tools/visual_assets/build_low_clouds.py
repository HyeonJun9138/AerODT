"""The volume of torn cloud that hangs under a rain deck (visualization/web/low_clouds_volume.js).

python build_low_clouds.py [output folder]

Scud has the shape it has because it is torn: moist air rises in patches, eddies of every size draw the patches out into
sheets and threads, and what has been drawn out thin mixes with the dry air beside it and is gone. This does the same. A
field of random eddies, free of divergence and with the energy of open air (it falls with the size of the eddy), carries
patches of moist air for some minutes; then the air is mixed over a short distance, and where too little water is left there
is no cloud. The box repeats sideways.

One grey picture holds four cubes, layer after layer: how far a place is inside a cloud, how much water hangs there, and two
cubes of fine wisps (soft noise drawn out in the same way), ranked so that the share above a value is known.
Everything is computed from random numbers with a fixed seed: no photograph, no foreign data. Needs numpy, scipy, Pillow and
torch; some twenty seconds on a graphics card.
"""
import json
import math
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from scipy.ndimage import distance_transform_edt

ROOT = Path(__file__).resolve().parents[2]
DEVICE = 'cuda' if torch.cuda.is_available() else 'cpu'
SIDE, HIGH, RANGE = 8192.0, 640.0, 256.0        # metres; the farthest distance that is kept
CELLS, LAYERS = 256, 40                         # what is written; it is worked out twice as fine
WISP_CELLS = 64
SHEET_WIDTH = 2048
MINUTES, STEP_S, SHEAR = 7.0, 15.0, .004        # how long the eddies work; wind that grows with height (1/s)
EDDIES = ((2600.0, 700.0, .70, 900.0), (700.0, 220.0, .55, 380.0), (240.0, 70.0, .35, 150.0))   # largest, smallest (m), speed (m/s), life (s)
PATCH = dict(broad=1800.0, fine=600.0, gate=.05, steep=1.1, half=110.0, lift=70.0)
MIX_CELLS, DRY = 1.5, .28                       # how far the air mixes, and how much water it takes away


def eddy_field(cells, layers, tall, largest, smallest, speed, dice):
    """Random wind without divergence; a shallow layer has no wide deep updraughts."""
    kx = torch.fft.fftfreq(cells, d=SIDE / cells, device=DEVICE) * 2 * math.pi
    kz = torch.fft.fftfreq(layers, d=tall / layers, device=DEVICE) * 2 * math.pi
    KZ, KY, KX = torch.meshgrid(kz, kx, kx, indexing='ij')
    k2 = KX**2 + KY**2 + KZ**2
    k2[0, 0, 0] = 1
    k = k2.sqrt()
    size = k**(-11 / 6) * torch.exp(-(2 * math.pi / largest / k)**2) * torch.exp(-(k * smallest / (2 * math.pi))**2)
    size[0, 0, 0] = 0
    w = [torch.fft.fftn(torch.randn(layers, cells, cells, device=DEVICE, generator=dice)) * size for _ in range(3)]
    w[2] = w[2] * torch.clamp((KX**2 + KY**2).sqrt() / (2 * math.pi / 300), 0, 1)**1.5
    along = (KX * w[0] + KY * w[1] + KZ * w[2]) / k2
    v = torch.stack([torch.fft.ifftn(w[i] - K * along).real for i, K in enumerate((KX, KY, KZ))])
    return v * (speed / v.pow(2).mean().sqrt())


def read(field, x, y, z, tall):
    """A repeating field at places in metres."""
    n, layers = field.shape[-1] - 2, field.shape[-3] - 2
    gx = ((x / SIDE * n - .5) % n + 1) / (n + 1) * 2 - 1
    gy = ((y / SIDE * n - .5) % n + 1) / (n + 1) * 2 - 1
    gz = ((z / tall * layers - .5) % layers + 1) / (layers + 1) * 2 - 1
    return F.grid_sample(field, torch.stack([gx, gy, gz], -1)[None], mode='bilinear', align_corners=True)[0]


def ground_noise(cells, broad, fine, dice):
    kx = torch.fft.fftfreq(cells, d=SIDE / cells, device=DEVICE) * 2 * math.pi
    KY, KX = torch.meshgrid(kx, kx, indexing='ij')
    k = (KX**2 + KY**2).sqrt()
    k[0, 0] = 1
    size = k**(-1.4) * torch.exp(-(2 * math.pi / broad / k)**2) * torch.exp(-(k * fine / (2 * math.pi))**2)
    size[0, 0] = 0
    f = torch.fft.ifft2(torch.fft.fft2(torch.randn(cells, cells, device=DEVICE, generator=dice)) * size).real
    return f / f.std()


def read_ground(field, x, y):
    n = field.shape[-1]
    padded = F.pad(field[None, None], (1, 1, 1, 1), mode='circular')
    gx = ((x / SIDE * n - .5) % n + 1) / (n + 1) * 2 - 1
    gy = ((y / SIDE * n - .5) % n + 1) / (n + 1) * 2 - 1
    shape = gx.shape
    at = torch.stack([gx, gy], -1).view(1, shape[0], -1, 2)
    return F.grid_sample(padded, at, mode='bilinear', align_corners=True)[0, 0].view(shape)


def blur(a, cells):
    r = max(1, int(3 * cells + .5))
    x = torch.arange(-r, r + 1, device=DEVICE, dtype=torch.float32)
    k = torch.exp(-x * x / (2 * cells * cells))
    k /= k.sum()
    a = a[None, None]
    a = F.conv3d(F.pad(a, (r, r, 0, 0, 0, 0), mode='circular'), k.view(1, 1, 1, 1, -1))
    a = F.conv3d(F.pad(a, (0, 0, r, r, 0, 0), mode='circular'), k.view(1, 1, 1, -1, 1))
    return F.conv3d(F.pad(a, (0, 0, 0, 0, r, r), mode='replicate'), k.view(1, 1, -1, 1, 1))[0, 0]


def scraps(seed=3):
    dice = torch.Generator(device=DEVICE).manual_seed(seed)
    n, layers, tall = CELLS * 2, LAYERS * 2, 1024.0
    dx, dz = SIDE / n, HIGH / layers
    bands = [(eddy_field(256, 128, tall, big, small, v, dice), eddy_field(256, 128, tall, big, small, v, dice), life)
             for big, small, v, life in EDDIES]
    where = ground_noise(512, PATCH['broad'], PATCH['fine'], dice)
    middle, thick = ground_noise(512, 3200., 1200., dice), ground_noise(512, 1800., 600., dice)
    z, x = (torch.arange(layers, device=DEVICE) + .5) * dz, (torch.arange(n, device=DEVICE) + .5) * dx
    Z, Y, X = torch.meshgrid(z, x, x, indexing='ij')
    px, py, pz = X.clone(), Y.clone(), Z.clone()
    # Back in time from every cell to where its air came from.
    steps = int(MINUTES * 60 / STEP_S)
    for i in range(steps):
        t, wind = MINUTES * 60 - (i + .5) * STEP_S, 0
        for a, b, life in bands:
            wind = wind + a * math.cos(t / life) + b * math.sin(t / life)
        v = read(F.pad(wind[None], (1, 1, 1, 1, 1, 1), mode='circular'), px, py, pz, tall)
        px, py, pz = px - (v[0] + SHEAR * (pz - HIGH / 2)) * STEP_S, py - v[1] * STEP_S, pz - v[2] * STEP_S
    level = HIGH * .5 + PATCH['lift'] * read_ground(middle, px, py).clamp(-2, 2)
    half = PATCH['half'] * (1 + .35 * read_ground(thick, px, py).clamp(-1.6, 1.6))
    moist = ((read_ground(where, px, py) - PATCH['gate']) * PATCH['steep'] - ((pz - level) / half)**2 * .9 + .9) * .9
    water = ((blur(moist.clamp(0, 1), MIX_CELLS) - DRY) / (1 - DRY)).clamp(0, 1)
    water = water * (torch.minimum(Z, HIGH - Z) / 60).clamp(0, 1)
    # Distances on a grid half as fine sideways: as good after the smoothing, and eight times as quick.
    inside = (F.avg_pool3d(water[None, None], (1, 2, 2))[0, 0] > .03).cpu().numpy()
    wide, pad = dx * 2, 14
    inside = np.pad(inside, ((3, 3), (pad, pad), (pad, pad)), mode='wrap')
    inside[:3] = inside[-3:] = False
    away, deep = (distance_transform_edt(m, sampling=(dz, wide, wide)) for m in (~inside, inside))
    skin = np.where(inside, deep - wide * .4, -(away - wide * .4))[3:-3, pad:-pad, pad:-pad].astype(np.float32)
    skin = blur(torch.tensor(skin, device=DEVICE), .55)
    small = lambda a: F.avg_pool3d(a[None, None], (2, a.shape[1] // CELLS, a.shape[2] // CELLS))[0, 0]
    byte = lambda a: (a * 255).round().clamp(0, 255).to(torch.uint8).cpu().numpy()
    return byte(small(skin) / RANGE * .5 + .5), byte(small(blur(water, .6)))


def wisps(seed=5):
    n = WISP_CELLS * 2
    torch.manual_seed(seed)
    k = torch.fft.fftfreq(n, device=DEVICE) * n
    KZ, KY, KX = torch.meshgrid(k, k, k, indexing='ij')
    kk = (KX**2 + KY**2 + KZ**2).sqrt()
    kk[0, 0, 0] = 1

    def noise(low, high, power):
        size = kk**(-power) * torch.exp(-(low / kk)**4) * torch.exp(-(kk / high)**2)
        size[0, 0, 0] = 0
        f = torch.fft.ifftn(torch.fft.fftn(torch.randn(n, n, n, device=DEVICE)) * size).real
        return f / f.std()

    def swirl(low, high, cells):
        w = [torch.fft.fftn(noise(low, high, 1.8)) for _ in range(3)]
        along = (KX * w[0] + KY * w[1] + KZ * w[2]) / kk**2
        v = torch.stack([torch.fft.ifftn(w[i] - K * along).real for i, K in enumerate((KX, KY, KZ))])
        return v * cells / v.pow(2).mean().sqrt()

    def at(field, places):
        padded = F.pad(field[None], (1, 1, 1, 1, 1, 1), mode='circular')
        g = [((p % n) + 1) / (n + 1) * 2 - 1 for p in places]
        return F.grid_sample(padded, torch.stack(g, -1)[None], mode='bilinear', align_corners=True)[0]

    line = torch.arange(n, device=DEVICE, dtype=torch.float32)
    Z, Y, X = torch.meshgrid(line, line, line, indexing='ij')

    def drawn(low, high, power, eddies, steps):
        field, wind, p = noise(low, high, power), swirl(*eddies), [X.clone(), Y.clone(), Z.clone()]
        for _ in range(steps):
            v = at(wind, p)
            p = [p[i] - v[i] for i in range(3)]
        q = at(field[None], p)[0]
        rank = torch.empty(q.numel(), device=DEVICE)
        rank[q.flatten().argsort()] = torch.linspace(0, 1, q.numel(), device=DEVICE)
        a = F.avg_pool3d(rank.view(1, 1, n, n, n), 2)[0, 0]
        return (((a - a.mean()) / a.std() * .2 + .5).clamp(0, 1) * 255).round().to(torch.uint8).cpu().numpy()

    return drawn(2, 9, 1.6, (2, 10, 1.0), 9), drawn(6, 22, 1.6, (5, 24, .7), 8)


def side_by_side(cube):
    layers, size, _ = cube.shape
    across = SHEET_WIDTH // size
    sheet = np.zeros((-(-layers // across) * size, SHEET_WIDTH), np.uint8)
    for i, layer in enumerate(cube):
        sheet[i // across * size:i // across * size + size, i % across * size:i % across * size + size] = layer
    return sheet


def main():
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'models/visual_assets/environment/low_clouds'
    folder.mkdir(parents=True, exist_ok=True)
    sheet = np.concatenate([side_by_side(c) for c in (*scraps(), *wisps())], 0)
    Image.fromarray(sheet).save(folder / 'scraps.webp', 'WEBP', quality=75, method=6)
    (folder / 'scraps.json').write_text(json.dumps({
        'made_by': 'tools/visual_assets/build_low_clouds.py', 'source': 'computed, no photograph', 'licence': 'own work',
        'side_m': SIDE, 'high_m': HIGH, 'range_m': RANGE, 'cells': CELLS, 'layers': LAYERS, 'wisp_cells': WISP_CELLS,
        'sheet': [sheet.shape[1], sheet.shape[0]]}, indent=1) + '\n', encoding='utf-8', newline='\n')
    print(sheet.shape, (folder / 'scraps.webp').stat().st_size // 1024, 'KB')


if __name__ == '__main__':
    main()
