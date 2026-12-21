"""How the ground looks to a real camera on another day than the aerial photograph's (겉모습 차이), for the visual
position fix (2026-12-13 evening).

The simulator paints its ground with the very aerial photograph the drone carries as its map, so the photograph
matcher's task is easier there than over real ground. `appearance_change` makes a ground view look as a real
camera's would against an older photograph, at three strengths (`LEVELS`: weak, medium, strong): over a whole
flight the same light and colour (exposure, gamma, contrast, a hue turn, saturation, the season's colour of trees
and grass, the lens's softness), and at every exposure its own sensor noise, JPEG compression and cloud or building
shadows the photograph does not have. `AppearanceViews` puts it between a run and its views (localize.py
--appearance), and `matcher.py --appearance-train` learns with it.
"""
import cv2
import numpy as np

LEVELS = {
    "weak": dict(gain=.10, gamma=.10, contrast=.10, hue=4., sat=.10, season=0., blur=(0., .5), shadows=(0, 2),
                 shadow_dark=(.70, .85), noise=2., jpeg=85),
    "medium": dict(gain=.25, gamma=.25, contrast=.20, hue=10., sat=.25, season=.4, blur=(.5, 1.2), shadows=(1, 4),
                   shadow_dark=(.50, .75), noise=5., jpeg=60),
    "strong": dict(gain=.40, gamma=.45, contrast=.35, hue=18., sat=.45, season=.8, blur=(1., 2.), shadows=(2, 6),
                   shadow_dark=(.35, .60), noise=10., jpeg=35),
}


def appearance_change(view, level, flight, frame):
    """A ground view (s x s x 4 uint8: RGB and the mask of what the lens saw) as a real camera on another day would
    give it. `flight` draws what holds for the whole flight (a generator made afresh from the same seed for every
    exposure of a flight), `frame` what changes at every exposure."""
    p = LEVELS[level]
    mask = view[..., 3] > 127
    rgb = view[..., :3].astype(np.float32) / 255.
    gain = 1 + flight.uniform(-p["gain"], p["gain"])
    gamma = float(np.exp(flight.uniform(-p["gamma"], p["gamma"])))
    contrast = 1 + flight.uniform(-p["contrast"], p["contrast"])
    hue = flight.uniform(-p["hue"], p["hue"])
    saturation = 1 + flight.uniform(-p["sat"], p["sat"])
    season = p["season"] * flight.uniform(.5, 1.)
    blur = flight.uniform(*p["blur"])
    # Colour: trees and grass turned toward autumn yellow and paled, then a hue turn and saturation for everything.
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    green = (rgb[..., 1] > rgb[..., 0] * 1.05) & (rgb[..., 1] > rgb[..., 2] * 1.05) & mask
    hsv[..., 0][green] -= 40. * season
    hsv[..., 1][green] *= 1 - .3 * season
    hsv[..., 0] = (hsv[..., 0] + hue) % 360.
    hsv[..., 1] = np.clip(hsv[..., 1] * saturation, 0, 1)
    rgb = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)
    # Light: contrast about the view's mean, exposure, gamma.
    mean = rgb[mask].mean() if mask.any() else .5
    rgb = np.clip((rgb - mean) * contrast + mean, 0, 1) * gain
    rgb = np.clip(rgb, 0, 1) ** gamma
    if blur > .05:
        rgb = cv2.GaussianBlur(rgb, (0, 0), blur)
    # Shadows the photograph does not have: soft dark patches, anew at every exposure.
    s = view.shape[0]
    for _ in range(int(frame.integers(p["shadows"][0], p["shadows"][1] + 1))):
        patch = np.zeros((s, s), np.float32)
        centre = tuple(int(v) for v in frame.uniform(0, s, 2))
        axes = (int(frame.uniform(12, 45)), int(frame.uniform(8, 30)))
        cv2.ellipse(patch, centre, axes, frame.uniform(0, 180), 0, 360, 1., -1)
        patch = cv2.GaussianBlur(patch, (0, 0), 4.)
        rgb = rgb * (1 - patch[..., None] * (1 - frame.uniform(*p["shadow_dark"])))
    rgb = rgb + frame.normal(0, p["noise"] / 255., rgb.shape).astype(np.float32)
    out = (np.clip(rgb, 0, 1) * 255).round().astype(np.uint8)
    ok, data = cv2.imencode(".jpg", out[..., ::-1], [cv2.IMWRITE_JPEG_QUALITY, int(p["jpeg"])])
    if ok:
        out = cv2.imdecode(data, cv2.IMREAD_COLOR)[..., ::-1]
    out = out * mask[..., None]
    return np.concatenate([out.astype(np.uint8), view[..., 3:4]], 2)


class AppearanceViews:
    """A run's ground views (views.npy) with every exposure changed by `appearance_change` at one strength: the same
    light and colour over each flight (seeded by the flight), noise, JPEG and shadows anew at every exposure. Indexed
    as the views are; anything but a single index is handed through unchanged."""

    def __init__(self, views, poses, level, seed=0):
        if level not in LEVELS:
            raise ValueError(f"No appearance level {level!r}: {', '.join(LEVELS)}")
        self.base, self.level, self.seed = views, level, int(seed)
        self.runs = poses[:, 7].astype(int)
        self.shape, self.dtype = views.shape, views.dtype

    def __len__(self):
        return len(self.base)

    def __getitem__(self, i):
        view = np.asarray(self.base[i])
        if not isinstance(i, (int, np.integer)):
            return view
        run = int(self.runs[i])
        return appearance_change(view, self.level, np.random.default_rng([self.seed, run]),
                                 np.random.default_rng([self.seed, run, int(i)]))
