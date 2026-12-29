"""Where the KP-2C's landing gear stands and turns: read by blender/kp2c_parts.py (which draws it), kp2c_details.py (which
gives the turning parts their nodes) and the tests. Metres at the 2.4 m span; +Y up, +Z nose, +X port.

A positive angle steers the nose wheels to starboard and rolls a wheel forward, as on the fixed-wing drones
(drone_fixedwing_spec.py).
"""
import math

GROUND = -.17                                                              # the tyre contact plane
NOSE_TOP, NOSE_LOW = (0., .030, .4972), (0., -.100, .5323)                  # the raked strut: its head and its foot
NOSE_AXLE, NOSE_RADIUS, NOSE_HALF, NOSE_TRACK = (0., GROUND + .045, .546), .045, .0139, .0293
MAIN_AXLE, MAIN_RADIUS, MAIN_HALF = (.2759, GROUND + .0453, -.1084), .0453, .0141
COLLAR_Y = -.036                                                            # height of the steering collar on the strut

_run = [low - top for low, top in zip(NOSE_LOW, NOSE_TOP)]
RAKE = tuple(round(v / math.hypot(*_run), 9) for v in _run)                 # down the strut
COLLAR = tuple(round(t + v * (COLLAR_Y - NOSE_TOP[1]) / RAKE[1], 9) for t, v in zip(NOSE_TOP, RAKE))

STEER, NOSE_WHEEL, MAIN_WHEELS = "DRONE_NOSE_STEER", "DRONE_NOSE_WHEEL", "DRONE_WHEELS"
# node, the node it hangs on, pivot, axis, channel. Both main wheels stand on one line, so they are one part.
MOVERS = ((STEER, None, COLLAR, RAKE, "nose_steer"),
          (NOSE_WHEEL, STEER, NOSE_AXLE, (1, 0, 0), "wheels"),
          (MAIN_WHEELS, None, (0., *MAIN_AXLE[1:]), (1, 0, 0), "wheels"))
RADIUS = {NOSE_WHEEL: NOSE_RADIUS, MAIN_WHEELS: MAIN_RADIUS}
STEER_LIMIT_DEG = 24                                                        # the travel of the rudder it is linked to
