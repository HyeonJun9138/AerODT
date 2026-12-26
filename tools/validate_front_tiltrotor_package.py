"""Compare the manifest to the compiled effective overlay and its pinned H2 input."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

ROOT=Path(__file__).resolve().parents[1]
PACKAGE=ROOT/'models/packages/vehicles/air/front_tiltrotor_uam/0.1.0'


def validate(probe):
    manifest=json.loads((PACKAGE/'manifest.json').read_text())
    base=PACKAGE.parents[1]/manifest['base_package']/'representative_config_v77.hpp'
    # The text counts, not the line ends a checkout gives it.
    if hashlib.sha256(base.read_bytes().replace(b'\r\n',b'\n')).hexdigest()!=manifest['base_header_sha256']:
        raise ValueError('Calibrated H2 baseline changed')
    actual=json.loads(subprocess.check_output([str(Path(probe).resolve()),'--describe','front_tiltrotor'],cwd=ROOT,text=True))
    for key in ('package_id','version','airframe','controller','physics','rotor_count','tilt_count','rotor_supported_turn_speed_mps'):
        if manifest[key]!=actual[key]:raise ValueError(f'Manifest/compiled topology mismatch: {key}')
    if manifest['model']['airframe-setup']!=actual['airframe'] or actual['mass_kg']!=1600:
        raise ValueError('Model identity mismatch')
    if len(set(manifest['front_rotor_ids']+manifest['rear_rotor_ids']))!=4:
        raise ValueError('Duplicate rotor identities')
    for key in ('front_rotor_ids','rear_rotor_ids'):
        if set(manifest[key])!=set(actual[key]):raise ValueError('Manifest identity/mounting position mismatch: '+key)
    if set(actual['tilt_target_ids'])!=set(manifest['front_rotor_ids']):
        raise ValueError('Tilt target identities must be exactly the front rotor pair')
    return actual


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--probe',required=True)
    print(json.dumps(validate(p.parse_args().probe)))
