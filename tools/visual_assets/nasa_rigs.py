"""Which modelled part of a NASA reference aircraft goes on which node of its rig. build_nasa_aircraft.py reads this.

A rig is a dict:
  keep      nodes taken over from the original file (source/rig.json holds their places); a hinge keeps what hangs on it
  hang      {node: (parent, like)}     nodes that are new, or that move to another parent: they stand where `like` does
                                       (another node), or at the parent's own place for None
  mesh      {node: [piece, ...]}       a piece is (group, at, mirror, {finish: finish}):
                group   the name before `__` of the parts from Blender
                at      None: the part was drawn where it stands, in cruise; a rotor node: it was drawn about that hub
                        with its shaft up (x forward, y up, z starboard) and is turned to the shaft of that node as the
                        file rests: down for a rotor that rests in cruise, not at all for a lifting rotor, a little for a
                        canted one
                mirror  the starboard part as its mirror image; for at=None in the plane z = middle
  share     [[node, ...], ...]         nodes whose pieces are the same seen from the node: one mesh for all of them
  rotors    {rotor node: (group, mirror)}   `<group>__hub`, `<group>__blades` and the shutter's sweep
  hull      the fuselage's node, 'VSP_Fuselage' unless said; it gets the plain skin material, and from afar the hubs of
            rotors that no other node carries
  compact_spins   True: the compact model keeps its blades on turning nodes (large rotors); otherwise they stand still
                  in it, which saves a draw a rotor
  links     the screw actuators (rotor_linkage.js, style 'ema'), their pins in metres at cruise, see tiltwing
  surfaces  {node: (group, parent, at, mirror, mix)}   control surfaces that turn in the near model; the parts file carries the
            two ends of each hinge. The node stands on the hinge under `parent`; at, mirror as in a piece. mix: degrees per
            degree of command (control_surface_pose.js), positive for a trailing edge going up, a fin's to starboard.
  steer     degrees the nose wheel turns either way (trailing_gear.py), where its doors allow less than usual
  cabin     nav        where the shared panel's NAV display stands (z from the middle)
            stick, throttle   anchors of the two inceptors, from nav
            pedals     (z, dy) of the pilot's pedals, from nav
            floor      floor height;  seat, person: how far the seat's and the figure's origin stand from each seat node
"""

from nasa_rigs_rotorcraft import RIGS as ROTORCRAFT, surfaces  # the helicopter and the quadrotors, in a file of their own


def ducts(middle=0.0, nav=(3.170, 1.640, 0.0), floor=.852, vanes=()):
    """Six ducts in three pairs, starboard ones turning clockwise seen from above. vanes: the mix of the exit flap in each."""
    def rig(rotors):
        keep = ['AeroDT_Meter_Forward_Frame', 'VSP_Fuselage', 'AeroDT_Cabin', *(f'Cabin_{k}_0{i}' for k in ('passenger', 'occupant') for i in range(1, 7)),
                'AeroDT_Light_Tail', 'AeroDT_Beacon']
        moving = surfaces('VSP_Fuselage', wing={'flaperon': .5, 'aileron': 1}, rudder=True)
        hang, mesh, spin = {}, {'VSP_Fuselage': [('airframe', None, False, {})], 'AeroDT_Light_Tail': [('tail_light', None, False, {})],
                                'AeroDT_Beacon': [('beacon', None, False, {})]}, {}
        for i, rotor in enumerate(rotors):
            hinge, port = f'AeroDT_Hinge_rotor_{i}', i % 2 == 1
            keep += [hinge, rotor]
            hang[f'VSP_Duct_{i}'] = (hinge, rotor)
            if vanes:                                             # it turns about the duct's own tilt axis
                moving[f'VSP_HVane_{i}'] = ('vane', hinge, rotor, port, vanes[i])
            else:
                hang[f'VSP_HVane_{i}'] = (hinge, rotor)
            hang[f'AeroDT_Tilt_Hinge_rotor_{i}_trunnion'] = ('AeroDT_Meter_Forward_Frame', hinge)
            mesh[f'VSP_Duct_{i}'] = [('duct', rotor, port, {})]
            spin[rotor] = ('rotor', port)
        for light, i, finish in (('AeroDT_Light_Starboard', 0, {}), ('AeroDT_Light_Port', 1, {'NASA_Light_Green': 'NASA_Light_Red', 'lamp_green': 'lamp_red'})):
            hang[light] = (f'AeroDT_Hinge_rotor_{i}', rotors[i])
            mesh[light] = [('lamp', rotors[i], i == 1, finish)]
        return dict(keep=keep, hang=hang, mesh=mesh, rotors=spin, middle=middle, surfaces=moving,
                    share=[[f'VSP_Duct_{i}' for i in range(side, 6, 2)] for side in (0, 1)],
                    cabin=dict(nav=nav, stick=(-.500, -.372, 0.0), throttle=(-.470, -.372, -.600), pedals=(-.320, -.088), floor=floor,
                               seat=(-.091, 0.0), person=(-.091, 0.0)))
    return rig


def tiltwing(middle=-.0926256):
    """Six proprotors on the turning wing, two fans on the tail. The blades stand as the published model parks them, so
    the port rotors are a part of their own."""
    right, left = ['AeroDT_Rotor_9', 'AeroDT_Rotor_15', 'AeroDT_Rotor_21'], ['AeroDT_Rotor_27', 'AeroDT_Rotor_33', 'AeroDT_Rotor_39']
    keep = ['AeroDT_Meter_Forward_Frame', 'VSP_Fuselage', 'AeroDT_Cabin', *(f'Cabin_{k}_0{i}' for k in ('passenger', 'occupant') for i in range(1, 7)),
            'AeroDT_MainWing_Tilt', 'VSP_Wing_1', *right, *left, 'AeroDT_RearLeft_Tilt', 'VSP_Motor_7', 'AeroDT_Rotor_51', 'AeroDT_RearRight_Tilt', 'VSP_Motor_8',
            'AeroDT_Rotor_58', 'AeroDT_Light_Port', 'AeroDT_Light_Starboard', 'AeroDT_Light_Tail', 'AeroDT_Beacon', 'AeroDT_Tilt_MainWing_Tilt_saddle']
    mesh = {'VSP_Fuselage': [('airframe', None, False, {})], 'AeroDT_Tilt_MainWing_Tilt_saddle': [('saddle', None, False, {})],
            'VSP_Wing_1': [('wing', None, False, {}), *(('nacelle', r, r in left, {}) for r in right + left)],
            'VSP_Motor_7': [('tailmotor', 'AeroDT_Rotor_51', False, {})], 'VSP_Motor_8': [('tailmotor', 'AeroDT_Rotor_58', True, {})],
            'AeroDT_Light_Starboard': [('lamp', 'AeroDT_Rotor_21', False, {})],
            'AeroDT_Light_Port': [('lamp', 'AeroDT_Rotor_39', True, {'NASA_Light_Green': 'NASA_Light_Red'})],
            'AeroDT_Light_Tail': [('tail_light', None, False, {})], 'AeroDT_Beacon': [('beacon', None, False, {})]}
    side = {'S': 1, 'P': -1}
    links = [dict(id=f'NASA_wing_actuator_{k}', side='right' if s > 0 else 'left', fixed=[1.500, 2.745, round(middle + s * .140, 6)],
                  moving_at_cruise=[1.986, 2.952, round(middle + s * .140, 6)], pivot=[1.38557, 3.07176, round(middle + s * .140, 6)], tilt_sign=1, rod_length=.462)
             for k, s in side.items()]
    moving = {**surfaces('VSP_Wing_1', wing={'flaperon': .5, 'aileron_inner': .8, 'aileron_outer': 1}), **surfaces('VSP_Fuselage', elevator=True, rudder=True)}
    return dict(keep=keep, hang={}, mesh=mesh, middle=middle, share=[], links=links, surfaces=moving,
                rotors={**{r: ('rotor', False) for r in right}, **{r: ('rotorp', True) for r in left}, 'AeroDT_Rotor_51': ('rotor', False), 'AeroDT_Rotor_58': ('rotorp', True)},
                cabin=dict(nav=(3.110, 1.762, 0.0), stick=(-.500, -.372, 0.0), throttle=(-.470, -.372, -.600), pedals=(-.320, -.088), floor=.974,
                           seat=(-.091, 0.0), person=(-.091, 0.0)))


def lift_cruise():
    """Eight lifting rotors on booms and a pusher; nothing tilts. The motors stand still, so they go with the airframe."""
    hull = 'VSP_Fuselage_***.main'
    stands = [('AeroDT_Rotor_80', 'AeroDT_Rotor_11', 'fronto', 'motorhung'), ('AeroDT_Rotor_86', 'AeroDT_Rotor_50', 'rearo', 'motorstood'),
              ('AeroDT_Rotor_68', 'AeroDT_Rotor_56', 'fronti', 'motorhung'), ('AeroDT_Rotor_74', 'AeroDT_Rotor_62', 'reari', 'motorstood')]
    keep = ['AeroDT_Meter_Forward_Frame', hull, 'AeroDT_Cabin', *(f'Cabin_{k}_0{i}' for k in ('passenger', 'occupant') for i in range(1, 7)),
            *(r for s in stands for r in s[:2]), 'AeroDT_Rotor_92', 'AeroDT_Light_Port', 'AeroDT_Light_Starboard', 'AeroDT_Light_Tail', 'AeroDT_Beacon']
    mesh = {hull: [('airframe', None, False, {}), *((motor, r, port, {}) for right, left, _, motor in stands for r, port in ((right, False), (left, True)))],
            'AeroDT_Light_Starboard': [('lamp', None, False, {})], 'AeroDT_Light_Port': [('lamp', None, True, {'NASA_Light_Green': 'NASA_Light_Red'})],
            'AeroDT_Light_Tail': [('tail_light', None, False, {})], 'AeroDT_Beacon': [('beacon', None, False, {})]}
    return dict(keep=keep, hang={}, mesh=mesh, middle=0.0, share=[], hull=hull,
                rotors={**{r: (group, port) for right, left, group, _ in stands for r, port in ((right, False), (left, True))}, 'AeroDT_Rotor_92': ('pusher', False)},
                surfaces=surfaces(hull, wing={'flaperon_inner': .4, 'flaperon_outer': .6, 'aileron_inner': .8, 'aileron_outer': 1}, elevator=True, rudder=True),
                # The lifting rotors have nothing to do in cruise and stand still there.
                stops={r: 85 for s in stands for r in s[:2]},
                cabin=dict(nav=(3.116, 1.887, 0.0), stick=(-.500, -.372, 0.0), throttle=(-.470, -.372, -.600), pedals=(-.320, -.088), floor=1.099,
                           seat=(-.091, 0.0), person=(-.091, 0.0)))


def multi_tiltrotor():
    """Six nacelles, each on its own hinge, all leaning forward for cruise: two at the wing tips, two in the forks of the
    booms, two with coaxial pairs on arms behind the wing. The file rests in hover."""
    pairs = [((4, 'AeroDT_Rotor_33'), (1, 'AeroDT_Rotor_21'), 'tipnacelle'), ((3, 'AeroDT_Rotor_29'), (2, 'AeroDT_Rotor_25'), 'boomnacelle'),
             ((6, 'AeroDT_Rotor_40'), (5, 'AeroDT_Rotor_36'), 'rearnacelle')]
    hull = 'VSP_FuselageGeom'
    keep = ['AeroDT_Meter_Forward_Frame', hull, 'AeroDT_Cabin', *(f'Cabin_{k}_0{i}' for k in ('passenger', 'occupant') for i in range(1, 7)),
            *(f'{n}_{i}' for i in range(1, 7) for n in ('AeroDT_Hinge_rotor', 'VSP_Nacelle')), *(f'AeroDT_Rotor_{n}' for n in (21, 25, 29, 33, 36, 38, 40, 42)),
            'AeroDT_Light_Port', 'AeroDT_Light_Starboard', 'AeroDT_Light_Tail', 'AeroDT_Beacon']
    mesh = {hull: [('airframe', None, False, {})],
            **{f'VSP_Nacelle_{i}': [(group, rotor, port, {})] for right, left, group in pairs for (i, rotor), port in ((right, False), (left, True))},
            'AeroDT_Light_Starboard': [('lamp', 'AeroDT_Rotor_33', False, {})], 'AeroDT_Light_Port': [('lamp', 'AeroDT_Rotor_21', True, {'NASA_Light_Green': 'NASA_Light_Red'})],
            'AeroDT_Light_Tail': [('tail_light', None, False, {})], 'AeroDT_Beacon': [('beacon', None, False, {})]}
    return dict(keep=keep, hang={}, mesh=mesh, middle=0.0, share=[], hull=hull,
                rotors={'AeroDT_Rotor_33': ('rotor', False), 'AeroDT_Rotor_29': ('rotor', False), 'AeroDT_Rotor_21': ('rotor', True), 'AeroDT_Rotor_25': ('rotor', True),
                        'AeroDT_Rotor_40': ('upper', False), 'AeroDT_Rotor_36': ('upper', True), 'AeroDT_Rotor_38': ('lower', False), 'AeroDT_Rotor_42': ('lower', True)},
                surfaces=surfaces(hull, wing={'flaperon': .5, 'aileron_inner': .8, 'aileron_outer': 1}, elevator=True, rudder=True),
                cabin=dict(nav=(3.035, 1.620, 0.0), stick=(-.500, -.372, 0.0), throttle=(-.470, -.372, -.600), pedals=(-.320, -.088), floor=.842,
                           seat=(-.091, 0.0), person=(-.091, 0.0)))


RIGS = {
    # wing-tip ducts, tail ducts, nose ducts: their exit flaps do the work of ailerons, elevators and a canard
    'nasa_tiltduct_direct': ducts(vanes=({'roll': .6}, {'roll': -.6}, {'pitch': 1}, {'pitch': 1}, {'pitch': -.6}, {'pitch': -.6}))(['AeroDT_Rotor_4', 'AeroDT_Rotor_12', 'AeroDT_Rotor_21', 'AeroDT_Rotor_29', 'AeroDT_Rotor_38', 'AeroDT_Rotor_46']),
    'nasa_tiltduct_cross': ducts()(['AeroDT_Rotor_4', 'AeroDT_Rotor_10', 'AeroDT_Rotor_17', 'AeroDT_Rotor_23', 'AeroDT_Rotor_30', 'AeroDT_Rotor_36']),
    'nasa_tiltwing': tiltwing(),
    'nasa_lift_cruise': lift_cruise(),
    'nasa_multi_tiltrotor': multi_tiltrotor(),
}
RIGS.update(ROTORCRAFT)
