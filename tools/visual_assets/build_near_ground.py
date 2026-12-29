"""The structure of the ground close to the eye: four pictures that repeat without a seam, side by side in one file.

    python build_near_ground.py

    upper left   interlocking blocks     (the red of ground_grain.webp: Concrete Pavers)
    upper right  a lawn                  (its green: Leafy Grass)
    lower left   trodden earth           (made here: clods, small stones, crumbs, over the grain of Asphalt 04)
    lower right  worn asphalt            (road_detail.webp: Asphalt 04)

Only light and dark, about one half. What is broad is taken out: seen from the air it is the broad patches of a
picture that show its repeat, and the aerial photograph has those itself. Needs numpy, scipy and Pillow.
"""
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from scipy.spatial import cKDTree

ENVIRONMENT = Path(__file__).resolve().parents[2] / 'models/visual_assets/environment'
SIZE = 1024
random = np.random.default_rng(20261230)


def blur(picture, sigma):
    return gaussian_filter(picture, sigma, mode='wrap')


def even(picture, spread, broad=60, most=3.):
    """Without what is broad, with one spread, and nothing far outside it."""
    picture = picture - blur(picture, broad)
    picture = picture / picture.std()
    return np.clip(.5 + np.tanh(picture / most) * most * spread, 0, 1)


def channel(name, index):
    return np.asarray(Image.open(ENVIRONMENT / 'urban_photography' / name).convert('RGB'), np.float32)[..., index] / 255


def noise(sigma):
    field = blur(random.standard_normal((SIZE, SIZE)).astype(np.float32), sigma)
    return field / field.std()


def stones(count, small, large):
    """How high stones of all sizes stand out of the earth, their places at random, round the seam as well."""
    at, sizes = random.random((count, 2)) * SIZE, small * (large / small) ** (random.random(count) ** 3.2)
    y, x = np.mgrid[0:SIZE, 0:SIZE].astype(np.float32)
    # Uneven outlines: the place asked for is moved a little by a noise.
    x, y = x + 1.5 * noise(3), y + 1.5 * noise(3)
    tree = cKDTree(at, boxsize=SIZE)
    away, which = tree.query(np.stack([y % SIZE, x % SIZE], -1), k=4)
    height = 1 - (away / sizes[which]) ** 2
    best = np.argmax(height, -1)[..., None]
    height, which = np.take_along_axis(height, best, -1)[..., 0], np.take_along_axis(which, best, -1)[..., 0]
    tone = random.standard_normal(count)[which]
    return np.sqrt(np.clip(height, 0, 1)) * sizes[which], tone * (height > 0)


def lit(height, strength):
    """From the first row and column, which is the south west once it lies on the ground."""
    return strength * ((height - np.roll(height, 1, 1)) + (height - np.roll(height, 1, 0)))


def earth():
    clods = 5 * blur(np.abs(noise(9)), 1.2) + 3 * np.abs(noise(4)) + 1.1 * noise(1.6)
    high, tone = stones(2600, 1.6, 9)
    height = np.maximum(clods * .5, clods * .5 * (high <= 0) + high * .9)
    crumbs = channel('road_detail.webp', 0) - .5
    return lit(height, .55) + .35 * tone + 2.6 * crumbs + .10 * clods


def main():
    panels = [even(channel('ground_grain.webp', 0), .135, 120), even(channel('ground_grain.webp', 1), .17),
              even(earth(), .16), even(channel('road_detail.webp', 0), .13, most=4.)]
    sheet = np.vstack([np.hstack(panels[:2]), np.hstack(panels[2:])])
    target = ENVIRONMENT / 'surface_detail' / 'near_ground.webp'
    Image.fromarray(np.round(sheet * 255).astype(np.uint8), 'L').convert('RGB').save(target, quality=42, method=6)
    print(target.name, sheet.shape, target.stat().st_size, 'bytes', [round(float(p.mean()), 3) for p in panels],
          [round(float(p.std()), 3) for p in panels])


if __name__ == '__main__':
    main()
