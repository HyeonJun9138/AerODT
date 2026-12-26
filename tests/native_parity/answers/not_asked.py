"""Addresses no story asks, each with its reason: 'METHOD /address' or the address alone."""
FILES = 'fixed files of the page, handed out as they lie in the folder: no answer of the program'

REASONS = {
    # The reference alone has these; this program left them out (on_purpose.py).
    **{f'{method} /api/v1/integrated-operations/{rest}': 'left the new program with the clean-up of 2026-12-24 (REMOVED.md), no page asks it' for method, rest in (
        ('GET', 'options'), ('POST', 'environment'), ('POST', 'demand'), ('POST', 'plan'), ('POST', 'start'), ('GET', 'runs/{run_id}'), ('POST', 'runs/{run_id}/control'))},
    '/static': FILES, '/platform/web': FILES, '/solutions': FILES, '/visualization': FILES, '/communication': FILES, '/visual-assets': FILES, '/space-assets': FILES,
    'GET /api/v1/drone/camera-renderer/0.180.0/{asset:path}': FILES, 'GET /api/v1/drone/camera-jpeg/1.2.8/{asset:path}': FILES,
}

KEY = 'needs the key of a map provider, which no test uses; without one it says so'
TORCH = 'needs torch or cv2 in a Python of its own, installed in neither folder; the calculation stays Python'
# Asked, but never with an answer that is not a refusal: why.
ONLY_REFUSED = {
    'POST /api/camera/detect': TORCH, 'POST /api/v1/drone/urban/photoreal': TORCH, 'POST /api/v1/drone/urban/visual-fix': TORCH,
    'POST /api/v1/drone/urban/mask': 'no campus network was ever published in the workspace that came along', 'GET /api/v1/drone/urban/detail/{run_id}': 'no training run is kept',
    'GET /api/v1/drone/urban/comparison/{run_id}': 'no training run is kept', 'POST /api/v1/drone/urban/schedule': 'would register a task with Windows and start a training',
    'GET /api/v1/aam-watch/weather': 'asks a provider', 'GET /api/v1/flight-lab/controllers/{key}': 'exists only after the long study of a design, which runs in a process of its own; its calculations have cases of their own',
    'GET /api/v1/host/flight-log': 'a flight on the screen of the hosted version, which needs the container', 'WS /ws/display': 'the screen of the hosted version, which needs the container',
    'GET /api/visualization/buildings/endpoint': KEY, 'GET /api/visualization/terrain/endpoint': KEY, 'GET /api/visualization/vworld/3d/{path:path}': KEY,
    'GET /api/visualization/vworld/tiles/{layer}/{level}/{row}/{column}.{extension}': KEY, 'GET /api/visualization/imagery/orthophoto/{level}/{x}/{y}': 'no package of ground pictures is installed',
    'POST /api/simulation/scenario/example': 'the example day as a whole is refused by the reference too (its last stands do not fit); a morning of it is loaded and flown in example_day',
}
