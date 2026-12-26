"""Read-only render projection of the existing visual asset library."""
import hashlib
import json
import math
import os
from pathlib import Path
import threading
import time


# Public names are independent of delivery IDs and of the stored source artwork.
KP2_NAMES = {"kp2a": "KP2A", "kp2a_skid": "KP2A-SKID", "drone_kp2_mini": "KP2C"}


def display_files(asset):
    """Pair a library mesh with its own preview, including the as-built KP2C."""
    if asset.get("asset_id") == "drone_kp2_mini":
        visual = asset["vdt_visual"]
        return visual, visual["preview"]
    return asset["model"], asset.get("thumbnail") or {}


def cockpit_profile(value):
    """Reject malformed view geometry rather than moving a camera to NaN."""
    def vector(v):
        return isinstance(v,list) and len(v)==3 and all(isinstance(x,(int,float)) and not isinstance(x,bool) and math.isfinite(x) for x in v)

    def usable_frame(forward, up):
        if not vector(forward) or not vector(up):
            return False
        lengths = math.hypot(*forward), math.hypot(*up)
        if min(lengths) <= 1e-10:
            return False
        fx, fy, fz = (component / lengths[0] for component in forward)
        ux, uy, uz = (component / lengths[1] for component in up)
        return math.hypot(fy*uz-fz*uy, fz*ux-fx*uz, fx*uy-fy*ux) > 1e-10

    if not isinstance(value,dict) or value.get('schema_version')!=1:
        return None
    if not vector(value.get('eye')) or not usable_frame(value.get('forward'), value.get('up')):
        return None
    screens=value.get('screens',[])
    if not isinstance(screens,list) or not screens:
        return None
    for screen in screens:
        if not isinstance(screen,dict) or not vector(screen.get('center')):
            return None
        if not all(isinstance(screen.get(k),(int,float)) and math.isfinite(screen[k]) and screen[k]>0 for k in ('width','height')):
            return None
        if not all(vector(screen[k]) for k in ('right','up') if k in screen):
            return None
    if 'viewpoints' in value:
        seats = value['viewpoints'] if isinstance(value['viewpoints'], list) else []
        valid = [seat for seat in seats if isinstance(seat, dict) and vector(seat.get('eye'))
                 and usable_frame(seat.get('forward', value['forward']), seat.get('up', value['up']))]
        return {**value, 'viewpoints': valid}
    return value


def _stamp(path):
    """Size and time of a file, None when it is not there."""
    try:
        found=os.stat(path)
    except OSError:
        return None
    return found.st_size,found.st_mtime_ns


_kept=None  # (root, {file: stamp}, catalogue) of the library read last
_reading=threading.Lock()


def read_visual_catalog(root):
    """The catalogue of the library at `root`, for reading only: everybody is given the same object.

    It is made again when a file it was made from, or looked for in vain, has changed, come or gone.
    """
    global _kept
    root = Path(root).resolve()
    with _reading:
        if _kept is not None and _kept[0]==root and all(_stamp(path)==stamp for path,stamp in _kept[1].items()):
            return _kept[2]
        # Each file is stamped before it is read: a change during the reading is seen the next time.
        seen={}
        began=time.time_ns()
        catalogue=_make_catalog(root,seen)
        # A file written just now may be written again within the same tick of the file system's clock: read it again next time.
        settled=all(stamp is None or abs(began-stamp[1])>2_000_000_000 for stamp in seen.values())
        _kept=(root,seen,catalogue) if settled else None
        return catalogue


def _make_catalog(root,seen):
    def stamped(path):
        seen[str(path)]=_stamp(path)
        return path
    def safe(relative):
        path=(root/relative).resolve()
        if not path.is_relative_to(root):
            raise ValueError('Visual asset path escapes library')
        return stamped(path)
    document=json.loads(stamped(root/'catalog.json').read_text(encoding='utf-8'))
    assets=[]
    for entry in document['assets']:
        if 'metadata' not in entry:
            assets.append(entry)
            continue
        path=safe(entry['metadata'])
        meta=json.loads(path.read_text(encoding='utf-8'))
        rights=meta.get('rights',{})
        if rights.get('public_export') is not True:
            continue
        mesh,thumbnail=display_files(meta)
        model=safe(path.parent.relative_to(root)/mesh['path'])
        if not model.is_file():
            continue
        kind=('person' if meta['category'].startswith('people/') else
              'aircraft' if meta['category'].startswith('aircraft/') else 'satellite')
        display=meta.get('display',{})
        size=display.get('browser_measured_extent') or display.get('reference_extent_m') or (32 if kind=='aircraft' else 16)
        entry={'asset_id':meta['asset_id'],'kind':kind,
            'uri':'/visual-assets/'+model.relative_to(root).as_posix(),
            'metadata_uri':'/visual-assets/'+path.relative_to(root).as_posix(),
            'size_m':size,'temporary':False,'representative':True,
            'title':KP2_NAMES.get(meta['asset_id'],meta.get('title',meta['asset_id'])),
            'attribution':'; '.join(str(rights.get(key,'')) for key in ('credit','label','url'))}
        # A flight-only rig never replaces the acquired library model. Source
        # bytes and original appearance remain available to other consumers.
        flight = meta.get('flight_visual') or {}
        if flight.get('path'):
            flight_path = safe(path.parent.relative_to(root) / flight['path'])
            if flight_path.is_file():
                # `size_m` is the size this cabin class is drawn at and
                # `measured_m` is what the rig's own geometry measures, so the
                # display can scale one shared body to each class. Without a
                # measurement nothing is scaled: the rig is drawn as authored.
                entry['flight_visual'] = {'uri': '/visual-assets/' + flight_path.relative_to(root).as_posix(),
                    'rotors': flight.get('rotors', {}), 'note': flight.get('note', ''),
                    'size_m': flight.get('display_extent_m', size)}
                if flight.get('measured_extent_m'):
                    entry['flight_visual']['measured_m'] = flight['measured_extent_m']
                # An articulated landing gear (struts, links, wheels, light) the display can pose: gear_pose.js.
                gear = flight.get('landing_gear')
                if isinstance(gear, dict) and gear.get('legs'):
                    entry['flight_visual']['landing_gear'] = gear
                if flight.get('distant_path'):
                    distant_path = safe(path.parent.relative_to(root) / flight['distant_path'])
                    if distant_path.is_file():
                        entry['flight_visual']['distant_uri'] = '/visual-assets/' + distant_path.relative_to(root).as_posix()
                        if flight.get('distant_articulated') is True:
                            # Older articulated exteriors omitted the exposure surfaces.
                            rig = flight['rotors']
                            omitted = () if flight.get('distant_rotor_exposure') else (
                                'blur_node', 'blade_node', 'exposure_channel')
                            entry['flight_visual']['distant_rotors'] = {
                                'axis': rig['axis'],
                                'nodes': [{k: v for k, v in node.items() if k not in omitted}
                                          for node in rig['nodes']],
                                'tilt': {k: v for k, v in rig['tilt'].items() if k != 'links'},
                            }
                            if (flight.get('compact_path') and flight.get('distant_rotor_exposure') is True
                                    and flight.get('distant_sha256')
                                    and flight.get('compact_source_sha256') == flight['distant_sha256']):
                                compact = safe(path.parent.relative_to(root) / flight['compact_path'])
                                try:
                                    valid = (compact.is_file() and compact.stat().st_size == flight.get('compact_bytes')
                                             and hashlib.sha256(compact.read_bytes()).hexdigest() == flight.get('compact_sha256'))
                                except OSError:
                                    valid = False
                                if valid:
                                    entry['flight_visual']['compact_uri'] = '/visual-assets/' + compact.relative_to(root).as_posix()
        cockpit=cockpit_profile(meta.get('cockpit'))
        if cockpit is not None:
            entry['cockpit']=cockpit
        # The picture the library already produced during review. Browsing the
        # inventory should not have to download and render every model.
        if thumbnail.get('path'):
            picture=safe(path.parent.relative_to(root)/thumbnail['path'])
            if picture.is_file():
                entry['thumbnail']='/visual-assets/'+picture.relative_to(root).as_posix()
        # Which parts of the airframe turn, for a renderer that can turn them.
        # Which node a propeller is, and which way round it goes, is a property
        # of the model; the display only spins what the library declares.
        rotors=meta.get('rotors') or {}
        if rotors.get('nodes'):
            entry['rotors']={'axis':rotors.get('axis','y'),
                'nodes':[{'name':node['name'],'turn':node.get('turn',1),
                          **({'stop_at_tilt_deg':node['stop_at_tilt_deg']}
                             if 'stop_at_tilt_deg' in node else {})}
                         for node in rotors['nodes'] if node.get('name')]}
            # A tiltrotor's ducts swing forward as it transitions. Which parts
            # swing, and about which axis, is the airframe's own geometry.
            tilt=rotors.get('tilt') or {}
            if tilt.get('nodes'):
                entry['rotors']['tilt']={'axis':tilt.get('axis','z'),
                    'sign':-1 if float(tilt.get('sign',1))<0 else 1,
                    'frame':tilt.get('frame','parent'),
                    'nodes':[name for name in tilt['nodes'] if name]}
        assets.append(entry)
    # Original fallback assets have their own procedural schema; do not overwrite
    # the acquired 86-asset inventory or pretend their metadata formats are equal.
    procedural=stamped(root/'procedural_catalog.json')
    if procedural.is_file():
        entries=json.loads(procedural.read_text(encoding='utf-8'))['assets']
        ids={a['asset_id'] for a in assets}
        assets.extend(a for a in entries if a['asset_id'] not in ids)
    return {'schema_version':1,'assets':assets}
