"""Rigs of the four NASA rotorcraft for build_nasa_aircraft.py; the keys are explained in nasa_rigs.py.

Nothing tilts here. The pods, masts and servos under a rotor are drawn once about its hub and stand on the fuselage's
node; the rotors keep turning in the far and compact models (compact_spins), one draw each.
"""

ROOT = 'AeroDT_Meter_Forward_Frame'
LIGHTS = ['AeroDT_Light_Port', 'AeroDT_Light_Starboard', 'AeroDT_Light_Tail', 'AeroDT_Beacon']
CABIN = ['AeroDT_Cabin', *(f'Cabin_{k}_0{i}' for k in ('passenger', 'occupant') for i in range(1, 7))]
RED = {'NASA_Light_Green': 'NASA_Light_Red', 'lamp_green': 'lamp_red'}


def cabin(eye, middle=0.0):
    """The shared panel, the inceptors and the floor stand to the pilot's eye as in the other aircraft of the family."""
    return dict(nav=(round(eye[0] + .509, 4), round(eye[1] - .309, 4), 0.0), stick=(-.500, -.372, 0.0), throttle=(-.470, -.372, -.600),
                pedals=(-.320, -.088), floor=round(eye[1] - 1.097, 4), seat=(-.091, 0.0), person=(-.091, 0.0))


def surfaces(parent, wing=None, elevator=False, rudder=False, sides=None):
    """The usual roles. wing {name: share of the roll command}, less for the ones inboard; sides {name: starboard mix}; a
    V tail's panels have a share of pitch and of yaw, the yaw turned round for port."""
    out = {}
    for name, share in (wing or {}).items():
        for s, sign in (('S', 1), ('P', -1)):                     # rolling right lifts the starboard trailing edge
            out[f'NASA_{name}_{s}'] = (f'{name}_{s}', parent, None, False, {'roll': sign * share})
    for name, mix in {**({'elevator': {'pitch': 1}} if elevator else {}), **(sides or {})}.items():
        for s, sign in (('S', 1), ('P', -1)):
            out[f'NASA_{name}_{s}'] = (f'{name}_{s}', parent, None, False, {k: v * sign if k == 'yaw' and 'pitch' in mix else v for k, v in mix.items()})
    if rudder:
        out['NASA_rudder'] = ('rudder', parent, None, False, {'yaw': 1})
    return out


def rig(hull, rotors, fixed, lamps, eye, middle=0.0, surfaces=None):
    """rotors {node: (group, mirror)}; fixed [(group, rotor, mirror)] stand on the hull; lamps (starboard, port) pieces."""
    mesh = {hull: [('airframe', None, False, {}), *((g, r, m, {}) for g, r, m in fixed)], 'AeroDT_Light_Starboard': [lamps[0]], 'AeroDT_Light_Port': [lamps[1]],
            'AeroDT_Light_Tail': [('tail_light', None, False, {})], 'AeroDT_Beacon': [('beacon', None, False, {})]}
    return dict(keep=[ROOT, hull, *CABIN, *rotors, *LIGHTS], hang={}, mesh=mesh, rotors=rotors, hull=hull, middle=middle, share=[], compact_spins=True, surfaces=surfaces or {},
                cabin=cabin(eye, middle))


def quadrotor(front, rear, eye):
    """Four of the same rotor, port mirrored: one mesh a side."""
    rotors = {node: ('rotor', port) for pair in (front, rear) for port, node in zip((False, True), pair)}
    fixed = [('pod', r, m) for r, (_, m) in rotors.items()]
    return rig('VSP_Fuselage-100_cabin', rotors, fixed, (('lamp', front[0], False, {}), ('lamp', front[1], True, RED)), eye)


RIGS = {
    'nasa_quadrotor_collflap': quadrotor(('AeroDT_Rotor_32', 'AeroDT_Rotor_34'), ('AeroDT_Rotor_36', 'AeroDT_Rotor_38'), (1.4631, 1.9628)),
    'nasa_quadrotor_rpm': quadrotor(('AeroDT_Rotor_28', 'AeroDT_Rotor_30'), ('AeroDT_Rotor_32', 'AeroDT_Rotor_34'), (1.2273, 1.9628)),
    'nasa_qsmr': rig('VSP_Fuselage', {'AeroDT_Rotor_0': ('rotor', False)}, [('mast', 'AeroDT_Rotor_0', False)],
                     (('lamp', None, False, {}), ('lamp', None, True, RED)), (2.3647, 1.8598), surfaces=surfaces('VSP_Fuselage', elevator=True, sides={'rudder': {'yaw': 1}})) | {'steer': 30},            # the open doors stand close
    'nasa_side_by_side': rig('VSP_Fuselage_***.main', {'AeroDT_Rotor_6': ('rotor', False), 'AeroDT_Rotor_8': ('rotorp', True)},
                             [('mast', 'AeroDT_Rotor_6', False), ('mast', 'AeroDT_Rotor_8', True)],
                             (('lamp', None, False, {}), ('lamp', None, True, RED)), (2.7051, 1.4082), .42849,
                             surfaces('VSP_Fuselage_***.main', sides={'ruddervator': {'pitch': 1, 'yaw': .7}})),
}
