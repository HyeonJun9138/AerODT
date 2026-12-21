"""The gate lounge of a vertiport stand: the room its passengers wait in, round the stair and lift that bring them up.

What stood at a stand before was a glazed shelter 3.6 by 2.6 m (boarding_pavilion.glb): room for two, and no way
down. The layout now gives each stand a lounge (vertiport_layout.py: LOUNGE_*), and this is its model: a glazed room
9.6 by 5.2 m under a flat roof, a solid core at the cabinet's end with the lift's doors and the head of the stair
behind an upstand, a sliding door to the stand, benches along the back and the far end, and a departures screen.
It is written here in metres on the layout's own plan (along the row from the cabinet's end, up, front to back) and
saved in the unit envelope the other facilities use, so the page scales it by the layout's size as it does them.

The deck under it is the page's and cannot be cut, so the stair does not really go down: its well is drawn on the
floor inside the upstand, and the people who use it sink behind that upstand (passenger_boarding.js).

    python project_support/tools/visual_assets/build_gate_lounge.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_vertiport_facilities import Model, OUT  # noqa: E402

# The plan's own numbers (digital_twin/model_library/vertiport_layout.py, LOUNGE_*), written out again rather than
# imported: a tool that makes a model for the display does not reach into the environment model. They go into the
# manifest with the model, and project_support/tests/web_live/test_gate_lounge.py holds the two to each other.
LOUNGE_SIZE_M = (9.6, 5.2)
LOUNGE_HEIGHT_M = 3.6
LOUNGE_DOOR_M = (6.2, 1.8)            # the door's middle along the front wall, and its width
LOUNGE_STAIR_M = ((3.4, 3.2), (3.4, 0.55))
LOUNGE_SEATS_M = tuple((2.9 + 0.62 * k, 4.55, "front") for k in range(10)) + tuple((8.95, 1.2 + 0.62 * k, "row") for k in range(4))

LENGTH, DEPTH = LOUNGE_SIZE_M
HEIGHT = LOUNGE_HEIGHT_M
ROOF = 3.12                       # top of the roof; the lift's overrun stands above it
CEILING = 2.86
WALL = 0.14                       # the walls stand this far inside the envelope, under the roof's edge
CORE = ((0.25, 3.85), (0.30, 2.90))   # the core along the row and front to back: lift, then stair
LIFT_TO = 2.05
UPSTAND = 1.10
SEAT = 0.45


def lounge():
    m = Model('lounge')

    def B(material, a, y, d):
        """A box between two values along the row, two heights and two depths (metres)."""
        centre = [((a[0] + a[1]) / 2 - LENGTH / 2) / LENGTH, ((y[0] + y[1]) / 2 - HEIGHT / 2) / HEIGHT, ((d[0] + d[1]) / 2 - DEPTH / 2) / DEPTH]
        m.box(material, centre, [abs(a[1] - a[0]) / LENGTH, abs(y[1] - y[0]) / HEIGHT, abs(d[1] - d[0]) / DEPTH])

    (core_a0, core_a1), (core_d0, core_d1) = CORE
    door_a0, door_a1 = LOUNGE_DOOR_M[0] - LOUNGE_DOOR_M[1] / 2, LOUNGE_DOOR_M[0] + LOUNGE_DOOR_M[1] / 2
    front, back, near, far = WALL, DEPTH - WALL, WALL, LENGTH - WALL
    # --- floor, roof, structure ---
    B('limestone', (0, LENGTH), (0, 0.03), (0, DEPTH))
    B('cladding', (0, LENGTH), (CEILING + 0.06, ROOF - 0.05), (0, DEPTH))
    B('anodized', (0.07, LENGTH - 0.07), (ROOF - 0.05, ROOF - 0.018), (0.07, DEPTH - 0.07))
    B('cladding', (0.02, LENGTH - 0.02), (ROOF - 0.018, ROOF), (0.02, DEPTH - 0.02))
    B('anodized', (0, LENGTH), (CEILING, CEILING + 0.06), (0.04, DEPTH - 0.04))          # the soffit's edge
    B('rubber', (0.2, LENGTH - 0.2), (ROOF, ROOF + 0.015), (0.2, DEPTH - 0.2))            # the roof's membrane
    # Standing seams and two runs of recessed lights between acoustic rafts.
    for k in range(6):
        a = 2.7 + k * 1.22
        B('anodized', (a, a + 0.04), (ROOF + 0.015, ROOF + 0.047), (0.27, DEPTH - 0.27))
    for d in (1.22, 2.31, 3.44, 4.53):
        B('timber', (0.4 if d > core_d1 else 3.9, far - 0.2), (CEILING - 0.04, CEILING), (d - 0.47, d + 0.47))
    B('signal', (4.02, far - 0.25), (CEILING - 0.03, CEILING), (1.72, 1.80))
    B('signal', (0.49, far - 0.25), (CEILING - 0.03, CEILING), (3.95, 4.024))
    B('signal', (0.2, far - 0.06), (CEILING - 0.021, CEILING), (0.045, 0.08))
    posts = [near, 2.5, core_a1 + 0.06, door_a0 - 0.06, door_a1 + 0.06, 8.3, far]
    for a in posts:
        B('anodized', (a - 0.05, a + 0.05), (0.03, CEILING), (front - 0.05, front + 0.05))
    for a in (near, 2.5, 4.9, 7.2, far):
        B('anodized', (a - 0.05, a + 0.05), (0.03, CEILING), (back - 0.05, back + 0.05))
    # --- the core: the lift's shaft (to above the roof) and the stair's well ---
    # Leave the car hollow. The closed leaves hide the rise through the
    # floor. The lintel, returns and back wall remain visible when open.
    B('cladding', (core_a0, LIFT_TO), (2.12, HEIGHT - 0.02), (core_d0, core_d1))
    B('timber', (core_a0, LIFT_TO), (0.03, 2.12), (core_d0, core_d0 + 0.06))
    B('cladding', (core_a0, core_a0 + 0.055), (0.03, 2.12), (core_d0, core_d1))
    B('cladding', (LIFT_TO - 0.055, LIFT_TO), (0.03, 2.12), (core_d0, core_d1))
    B('anodized', (core_a0 - 0.03, LIFT_TO + 0.03), (HEIGHT - 0.05, HEIGHT), (core_d0 - 0.03, core_d1 + 0.03))
    for i in range(3):                                                                     # the overrun's louvres
        B('anodized', (core_a0 + 0.3, LIFT_TO - 0.3), (ROOF + 0.12 + i * 0.07, ROOF + 0.15 + i * 0.07), (core_d1, core_d1 + 0.015))
        B('anodized', (core_a0 + 0.3, LIFT_TO - 0.3), (ROOF + 0.08 + i * 0.065, ROOF + 0.11 + i * 0.065), (core_d0 - 0.03, core_d0))
    lift_mid = (core_a0 + LIFT_TO) / 2
    B('anodized', (lift_mid - 0.62, lift_mid + 0.62), (2.12, 2.24), (core_d1, core_d1 + 0.03))
    for side in (-1, 1):
        B('anodized', (lift_mid + side * 0.52, lift_mid + side * 0.90), (0.03, 2.12), (core_d1 - 0.065, core_d1 + 0.03))
        # The cladding texture repeats. Two whole U repeats encode each
        # travel direction without extra meshes, materials or draw calls.
        uv = m.parts['cladding'][2]
        start = len(uv)
        B('cladding', (lift_mid + side * 0.004, lift_mid + side * 0.53), (0.03, 2.12), (core_d1 - 0.09, core_d1 - 0.07))
        uv[start:] = [[u + side * 2, v] for u, v in uv[start:]]
    B('anodized', (lift_mid - 0.22, lift_mid + 0.22), (2.28, 2.40), (core_d1, core_d1 + 0.02))
    B('signal', (lift_mid - 0.11, lift_mid + 0.11), (2.32, 2.36), (core_d1 + 0.02, core_d1 + 0.025))
    B('anodized', (LIFT_TO - 0.20, LIFT_TO - 0.10), (1.02, 1.22), (core_d1, core_d1 + 0.02))       # the call plate
    B('signal', (LIFT_TO - 0.165, LIFT_TO - 0.135), (1.10, 1.14), (core_d1 + 0.02, core_d1 + 0.026))
    # the well: its front wall is the lounge's front, its open side has an upstand and a rail, its head is open
    B('cladding', (LIFT_TO, core_a1), (0.03, CEILING), (core_d0, core_d0 + 0.10))
    B('cladding', (core_a1 - 0.10, core_a1), (0.03, UPSTAND), (core_d0, core_d1))
    m.tube('anodized', [[(core_a1 - 0.05 - LENGTH / 2) / LENGTH, (UPSTAND + 0.06 - HEIGHT / 2) / HEIGHT, (core_d0 + 0.05 - DEPTH / 2) / DEPTH],
                        [(core_a1 - 0.05 - LENGTH / 2) / LENGTH, (UPSTAND + 0.06 - HEIGHT / 2) / HEIGHT, (core_d1 + 0.25 - DEPTH / 2) / DEPTH]], 0.006, 8)
    B('anodized', (core_a1 - 0.08, core_a1 - 0.02), (0.03, UPSTAND + 0.06), (core_d1 + 0.20, core_d1 + 0.26))   # the rail's newel
    well_mid = (LIFT_TO + core_a1 - 0.10) / 2
    B('anodized', (well_mid - 0.02, well_mid + 0.02), (0.03, 0.95), (core_d0 + 0.10, core_d1))                # the rail between the flights
    B('rubber', (LIFT_TO, core_a1 - 0.10), (0.03, 0.034), (core_d0 + 0.10, core_d1))                          # the well's darkness
    tread = 0.28
    for k in range(int((core_d1 - core_d0 - 0.10) / tread)):                                                   # the treads going down
        d = core_d1 - k * tread
        B('anodized', (LIFT_TO + 0.03, core_a1 - 0.13), (0.034, 0.038), (d - tread + 0.06, d - 0.015))
        B('signal', (LIFT_TO + 0.03, core_a1 - 0.13), (0.038, 0.041), (d - 0.04, d - 0.015))                  # each nosing
    # --- the front: solid at the core, glazed beyond it, a sliding door to the stand ---
    B('cladding', (near, core_a1), (0.03, CEILING), (front - 0.03, front + 0.03))
    # Fluted oak screen over the opaque stair core. The sign sits clear of
    # both the battens and the post behind it, inside the roof footprint.
    B('anodized', (0.24, 3.8), (0.08, 2.79), (0.081, 0.11))
    for k in range(18):
        a = 0.30 + k * 0.196
        B('timber', (a, a + 0.115), (0.12, 2.75), (0.042, 0.081))
    B('anodized', (0.9, 3.1), (1.80, 2.42), (0.012, 0.042))
    m.display('wayfinding', [2 / LENGTH - .5, 2.11 / HEIGHT - .5, .01 / DEPTH - .5],
              2.12 / LENGTH, .54 / HEIGHT, rows=(.01, .30))
    B('signal', (0.9, 3.1), (1.77, 1.80), (0.016, 0.039))
    for a0, a1 in ((core_a1 + 0.11, door_a0 - 0.11), (door_a1 + 0.11, 8.25), (8.35, far - 0.05)):
        B('limestone', (a0, a1), (0.03, 0.40), (front - 0.04, front + 0.04))                                   # a low sill
        B('clear', (a0, a1), (0.40, CEILING - 0.10), (front - 0.008, front + 0.008))
    B('anodized', (core_a1, far), (CEILING - 0.10, CEILING), (front - 0.04, front + 0.04))                    # the head of the glazing
    for side, a in ((-1, door_a0), (1, door_a1)):                                                              # the door's two leaves, standing open
        leaf = (a + side * 0.62, a - side * 0.28)
        B('clear', (min(leaf), max(leaf)), (0.06, 2.18), (front + 0.03, front + 0.042))
        B('anodized', (min(leaf), max(leaf)), (2.18, 2.24), (front + 0.02, front + 0.052))
        B('anodized', (min(leaf), max(leaf)), (0.03, 0.09), (front + 0.02, front + 0.052))
        B('anodized', (a - side * 0.28 - 0.02, a - side * 0.28 + 0.02), (0.03, 2.24), (front + 0.02, front + 0.052))
    B('anodized', (door_a0 - 0.11, door_a1 + 0.11), (2.24, 2.40), (front - 0.06, front + 0.08))               # the door's header
    B('clear', (door_a0, door_a1), (2.40, CEILING - 0.10), (front - 0.008, front + 0.008))
    B('signal', (door_a0 + 0.2, door_a1 - 0.2), (2.30, 2.34), (front - 0.068, front - 0.06))
    B('rubber', (door_a0, door_a1), (0.03, 0.036), (front - 0.3, front + 0.5))                                 # the mat
    # --- the back and the ends: glass over a sill ---
    for a0, a1 in zip((near, 2.55, 4.95, 7.25), (2.45, 4.85, 7.15, far)):
        B('clear', (a0 + 0.05, a1 - 0.05), (0.40, CEILING - 0.10), (back - 0.008, back + 0.008))
    B('limestone', (near, far), (0.03, 0.40), (back - 0.04, back + 0.04))
    B('anodized', (near, far), (CEILING - 0.10, CEILING), (back - 0.04, back + 0.04))
    for d0, d1 in ((front + 0.05, 2.55), (2.65, back - 0.05)):
        B('clear', (far - 0.008, far + 0.008), (0.40, CEILING - 0.10), (d0, d1))
    B('anodized', (far - 0.05, far + 0.05), (0.03, CEILING), (2.55, 2.65))
    B('limestone', (far - 0.04, far + 0.04), (0.03, 0.40), (front, back))
    B('anodized', (far - 0.04, far + 0.04), (CEILING - 0.10, CEILING), (front, back))
    B('cladding', (near - 0.03, near + 0.03), (0.03, CEILING), (front, core_d1))                               # the cabinet's end: solid by the lift
    for d in (1.04, 1.94, core_d1):
        B('anodized', (near - 0.044, near - 0.03), (0.05, CEILING - 0.04), (d - 0.012, d + 0.012))
    B('anodized', (near - 0.057, near - 0.03), (0.03, 0.17), (front, core_d1))
    B('clear', (near - 0.008, near + 0.008), (0.40, CEILING - 0.10), (core_d1 + 0.05, back - 0.05))
    B('limestone', (near - 0.04, near + 0.04), (0.03, 0.40), (core_d1, back))
    B('anodized', (near - 0.04, near + 0.04), (CEILING - 0.10, CEILING), (core_d1, back))
    # --- benches: along the back, and along the far end (the layout's seats sit on them) ---
    row = [a for a, d, faces in LOUNGE_SEATS_M if faces == 'front']
    end = [d for a, d, faces in LOUNGE_SEATS_M if faces == 'row']
    seat_d = LOUNGE_SEATS_M[0][1]
    B('anodized', (min(row) - 0.28, max(row) + 0.28), (SEAT + 0.2, SEAT + 0.27), (seat_d + 0.31, seat_d + 0.35))
    # Continuous seats, separate backrests. Leave the seated passenger anchors
    # and the walk between each row and the sliding doors unchanged.
    for a, d, facing in LOUNGE_SEATS_M:
        if facing == 'front':
            B('timber', (a - 0.287, a + 0.287), (SEAT + 0.055, SEAT + 0.46), (d + 0.26, d + 0.31))
        else:
            B('timber', (a + 0.26, a + 0.31), (SEAT + 0.055, SEAT + 0.46), (d - 0.287, d + 0.287))
    B('timber', (min(row) - 0.31, max(row) + 0.31), (SEAT - 0.05, SEAT), (seat_d - 0.26, seat_d + 0.26))
    for a in [min(row) - 0.2, max(row) + 0.2] + [row[k] + 0.31 for k in range(2, len(row) - 1, 3)]:
        B('anodized', (a - 0.025, a + 0.025), (0.03, SEAT + 0.40), (seat_d + 0.24, seat_d + 0.29))
        B('anodized', (a - 0.025, a + 0.025), (0.03, SEAT - 0.05), (seat_d - 0.22, seat_d - 0.17))
        B('anodized', (a - 0.021, a + 0.021), (SEAT + 0.18, SEAT + 0.215), (seat_d - 0.17, seat_d + 0.26))
    seat_a = next(a for a, d, faces in LOUNGE_SEATS_M if faces == 'row')
    B('anodized', (seat_a + 0.31, seat_a + 0.35), (SEAT + 0.2, SEAT + 0.27), (min(end) - 0.28, max(end) + 0.28))
    B('timber', (seat_a - 0.26, seat_a + 0.26), (SEAT - 0.05, SEAT), (min(end) - 0.31, max(end) + 0.31))
    for d in (min(end) - 0.2, max(end) + 0.2):
        B('anodized', (seat_a + 0.24, seat_a + 0.29), (0.03, SEAT + 0.40), (d - 0.025, d + 0.025))
        B('anodized', (seat_a - 0.22, seat_a - 0.17), (0.03, SEAT - 0.05), (d - 0.025, d + 0.025))
    # --- what a lounge has: a departures screen facing the seats, a bin, a planter by the door ---
    B('anodized', (4.48, 4.56), (0.03, 2.3), (core_d0 + 0.5, core_d0 + 0.58))
    B('anodized', (4.05, 4.99), (1.55, 2.25), (core_d0 + 0.585, core_d0 + 0.62))
    m.display('wayfinding', [4.52 / LENGTH - .5, 1.9 / HEIGHT - .5, (core_d0 + .632) / DEPTH - .5],
              .86 / LENGTH, .62 / HEIGHT, 1, rows=(.32, .98))
    B('cladding', (8.35, 8.70), (0.03, 0.80), (front + 0.25, front + 0.60))
    B('rubber', (8.38, 8.67), (0.80, 0.81), (front + 0.28, front + 0.57))
    B('limestone', (7.35, 7.95), (0.03, 0.50), (front + 0.2, front + 0.55))
    B('timber', (7.40, 7.90), (0.50, 0.52), (front + 0.25, front + 0.50))
    return m


def build():
    OUT.mkdir(parents=True, exist_ok=True)
    report = lounge().save(OUT / 'gate_lounge.glb')
    report.update(size_m=[LENGTH, DEPTH, HEIGHT], axes='x: along the row from the cabinet\'s end; y: up; z: front (the stand) to back',
                  stair_m=[list(p) for p in LOUNGE_STAIR_M], door_m=list(LOUNGE_DOOR_M),
                  seats_m=[[round(a, 3), round(d, 3), faces] for a, d, faces in LOUNGE_SEATS_M])
    manifest_path = OUT / 'manifest.json'
    raw = manifest_path.read_bytes()
    newline = '\r\n' if b'\r\n' in raw else '\n'
    manifest = json.loads(raw)
    manifest['assets'] = [item for item in manifest['assets'] if item['file'] != report['file']] + [report]
    manifest_path.write_bytes((json.dumps(manifest, indent=2) + '\n').replace('\n', newline).encode('utf-8'))
    return report


if __name__ == '__main__':
    print(json.dumps(build()))
