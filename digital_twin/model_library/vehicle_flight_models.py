"""Versioned aircraft bindings. Static definitions only; no runtime creation.

Physical parameters and controller identity come from each package manifest.
An explicit binding is required for every offered aircraft, including visual
substitutes. Adding an unknown aircraft never silently selects a controller.
"""
from dataclasses import dataclass, fields
from functools import lru_cache
import json
import math
from pathlib import Path

PACKAGES = Path(__file__).parent / 'packages/vehicles/air'
# Aircraft whose dynamics moved off the shared quad model: their own package
# (Joby, AMVLab) or the closest shape class (ADR 20261125_amvlab_eight_tilt).
# A plan saved while one of them still pinned the shared quad keeps what it recorded.
LEGACY_PINS = {asset: ('quad_tilt1600',) for asset in (
    'joby_s4', 'amvlab_evtol', 'x_57', 'nasa_lift_cruise', 'nasa_multi_tiltrotor',
    'nasa_tiltduct_direct', 'nasa_tiltduct_cross')}
# KP-2A flew the shared 1,600 kg front-tilt model until it took the VDT airframe's extract
# (ADR 20261214_kp2a_dynamics_tiers); a plan saved before keeps that model.
LEGACY_PINS['kp2a'] = ('front_tilt1600',)


@dataclass(frozen=True)
class FlightModel:
    id: str
    package_id: str
    package_version: str
    airframe: str
    controller_id: str
    mass_kg: float
    rotor_count: int
    tilt_count: int
    tested_cruise_mps: float
    label: str
    native_variant: str
    visual_asset_id: str
    rotor_ids: frozenset[str]
    tilting_rotor_ids: frozenset[str]

    def reference(self):
        # Keep deployment and visual provenance out of the saved physical pin.
        return {f.name: getattr(self, f.name) for f in fields(self)
                if f.name not in ('native_variant', 'visual_asset_id', 'rotor_ids', 'tilting_rotor_ids')}

    @property
    def cache_key(self):
        return self.id, self.package_id, self.package_version, self.controller_id


@lru_cache(maxsize=1)
def _catalog():
    return json.loads((PACKAGES / 'flight_model_bindings.json').read_text(encoding='utf-8'))


@lru_cache(maxsize=None)
def model(identifier):
    entry = _catalog()['models'].get(identifier)
    if entry is None:
        raise ValueError(f'flight_model: unknown model {identifier!r}')
    manifest = json.loads((PACKAGES / entry['package'] / 'manifest.json').read_text(encoding='utf-8'))
    front = manifest.get('front_rotor_ids', [])
    rear = manifest.get('rear_rotor_ids', [])
    rotors = frozenset(front + rear)
    tilting = frozenset(front) if manifest['airframe'] == 'vtol-front-tiltrotor' else rotors
    if (manifest['airframe'] != manifest['model']['airframe-setup'] or
            manifest['physics'] != 'fast-physics' or
            len(rotors) != len(front) + len(rear) or len(rotors) != manifest['rotor_count'] or
            len(tilting) != manifest['tilt_count'] or
            _catalog()['aircraft'].get(manifest['visual_asset_id']) != identifier):
        raise ValueError(f'flight_model: inconsistent aircraft package {identifier!r}')
    return FlightModel(identifier, manifest['package_id'], manifest['version'],
                       manifest['airframe'], manifest['controller'], float(manifest['model']['mass_kg']),
                       int(manifest['rotor_count']), int(manifest['tilt_count']),
                       float(manifest['validated_cruise_mps']), entry['label'], entry['native_variant'],
                       manifest['visual_asset_id'], rotors, tilting)


def for_aircraft(asset_id=None):
    asset_id = asset_id or 'projectairsim_airtaxi'
    identifier = _catalog()['aircraft'].get(asset_id)
    if identifier is None:
        raise ValueError(f'flight_model: no dynamics/controller binding for {asset_id!r}')
    return model(identifier)


def for_plan(plan):
    aircraft = plan.get('aircraft') or {}
    asset_id = aircraft.get('asset_id')
    selected = for_aircraft(asset_id)
    saved = aircraft.get('flight_model')
    if saved is None or saved == selected.reference():
        return selected
    # Before their own packages, Joby and AMVLab plans pinned the shared quad model.
    # Accept that exact pin so existing plans retain the dynamics they recorded.
    for identifier in LEGACY_PINS.get(asset_id, ()):
        original = model(identifier)
        if saved == original.reference():
            return original
    raise ValueError('flight_model: 기체 모델 설정이 변경되었습니다. 계획을 다시 생성하세요.')


@lru_cache(maxsize=None)
def eta_performance(identifier):
    """Nominal timing data, kept separate from the saved physical model pin."""
    if identifier is None:
        # Legacy unbound research routes retain an explicit generic estimate.
        return dict(acceleration_mps2=1.5, turn_acceleration_mps2=1.5,
                    turn_speed_mps=15., transition_s=12.)
    model(identifier)  # unknown bindings remain configuration errors
    package = _catalog()['models'][identifier]['package']
    values = json.loads((PACKAGES / package / 'eta_estimation.json').read_text(encoding='utf-8'))
    if values.get('schema_version') != 1:
        raise ValueError('eta_estimation: unsupported schema')
    result = {name: float(values[name]) for name in (
        'acceleration_mps2', 'turn_acceleration_mps2', 'turn_speed_mps', 'transition_s')}
    if not all(math.isfinite(value) and value > 0 for value in result.values()):
        raise ValueError('eta_estimation: coefficients must be finite and positive')
    return result
