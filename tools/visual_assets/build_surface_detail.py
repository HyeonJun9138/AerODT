"""One small tileable picture of natural structure, shared by the water, the ground and the woods.

python build_surface_detail.py [output folder]

512 x 512, four channels of 8 bits, repeating in both directions without a seam:
  red, green   the tilt of wind waves along and across the wind (0.5 is level)
  blue         the grain of open ground: tufts, clods and grit (mean 0.5)
  alpha        tree crowns seen from above, bright on top and dark in the gaps between
Everything is worked out here from fixed seeds, so the file can be made again bit for bit.
"""
import json, sys
from pathlib import Path
import numpy as np

SIZE = 512
ROOT = Path(__file__).resolve().parents[2]


def frequencies():
    f = np.fft.fftfreq(SIZE, 1 / SIZE)
    return np.meshgrid(f, f)


def band(rng, spectrum):
    """A periodic random surface whose energy over frequency is `spectrum`."""
    noise = np.fft.fft2(rng.standard_normal((SIZE, SIZE)))
    noise[0, 0] = 0
    return np.real(np.fft.ifft2(noise * spectrum)), noise * spectrum


def level(field, spread):
    field = (field - field.mean()) / (field.std() or 1)
    return np.clip(.5 + field / (2 * spread), 0, 1)


def waves():
    rng = np.random.default_rng(20261229)
    kx, ky = frequencies()
    k = np.hypot(kx, ky)
    k[0, 0] = 1
    peak = 5.0
    # Wind sea: a steep rise to the peak, a long tail of ripples, mostly running with the wind.
    energy = np.exp(-1.25 * (peak / k) ** 2) / k ** 3.55 * np.exp(-(k / 190) ** 2)
    along = kx / k
    spread = .22 + .78 * along ** 2 * (along > 0) + .16 * along ** 2 * (along <= 0)
    spectrum = np.sqrt(energy * spread)
    spectrum[0, 0] = 0
    _, height = band(rng, spectrum)
    tilt = [np.real(np.fft.ifft2(height * 2j * np.pi * axis)) for axis in (kx, ky)]
    scale = max(t.std() for t in tilt)
    return [np.clip(.5 + t / (scale * 6.4), 0, 1) for t in tilt]


def grain():
    rng = np.random.default_rng(41)
    kx, ky = frequencies()
    k = np.hypot(kx, ky)
    k[0, 0] = 1
    tufts, _ = band(rng, np.exp(-((k - 26) / 13) ** 2))
    clods, _ = band(rng, np.exp(-((k - 70) / 30) ** 2))
    grit, _ = band(rng, np.exp(-((k - 170) / 60) ** 2))
    tufts, clods, grit = (f / f.std() for f in (tufts, clods, grit))
    field = .55 * tufts + .55 * np.sign(clods) * np.abs(clods) ** 1.25 + .62 * grit - .22 * tufts * clods
    return level(field, 2.6)


def crowns():
    rng = np.random.default_rng(7)
    cells = 15
    step = SIZE / cells
    y, x = np.mgrid[0:SIZE, 0:SIZE].astype(float)
    best = np.zeros((SIZE, SIZE))
    for j in range(cells):
        for i in range(cells):
            cx, cy = (i + .5 + rng.uniform(-.42, .42)) * step, (j + .5 + rng.uniform(-.42, .42)) * step
            radius, tall = step * rng.uniform(.50, .82), rng.uniform(.72, 1.0)
            dx = (x - cx + SIZE / 2) % SIZE - SIZE / 2
            dy = (y - cy + SIZE / 2) % SIZE - SIZE / 2
            angle = np.arctan2(dy, dx)
            lobes = 1 + .10 * np.sin(angle * 5 + rng.uniform(0, 6.3)) + .07 * np.sin(angle * 9 + rng.uniform(0, 6.3))
            r = np.hypot(dx, dy) / (radius * lobes)
            best = np.maximum(best, tall * np.sqrt(np.clip(1 - r * r, 0, 1)))
    kx, ky = frequencies()
    k = np.hypot(kx, ky)
    leaves, _ = band(np.random.default_rng(8), np.exp(-((k - 75) / 40) ** 2))
    leaves /= leaves.std()
    return np.clip(best * (.90 + .085 * leaves) + .02, 0, 1)


def main():
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'models/visual_assets/environment/surface_detail'
    folder.mkdir(parents=True, exist_ok=True)
    across = waves()
    picture = np.dstack([*across, grain(), crowns()])
    pixels = np.round(picture * 255).astype(np.uint8)
    (folder / 'detail.bin').write_bytes(pixels.tobytes())
    (folder / 'detail.json').write_text(json.dumps({
        'size': SIZE, 'channels': ['wave tilt along the wind', 'wave tilt across the wind', 'ground grain', 'tree crowns from above'],
        'mean': [round(float(pixels[..., i].mean()) / 255, 4) for i in range(4)],
        'made_by': 'tools/visual_assets/build_surface_detail.py', 'source': 'computed, no photograph'}, indent=1) + '\n', encoding='utf-8', newline='\n')
    print(folder, pixels.shape, [round(float(pixels[..., i].std()), 1) for i in range(4)])
    return pixels


if __name__ == '__main__':
    main()
