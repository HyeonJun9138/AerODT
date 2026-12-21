"""Validation for the optional actuator_observation v1 wire extension."""
import math
import re


_TILT = frozenset(('rotor_id', 'command', 'actual_rad'))
_TILT_WITH_RATE = _TILT | {'target_rad', 'rate_radps'}


def validate_actuator_observation(value):
    def text(x):
        if not isinstance(x,str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}',x):
            raise ValueError('Invalid actuator identity')
    def number(x,low,high):
        if isinstance(x,bool) or not isinstance(x,(float,int)) or not math.isfinite(x) or not low<=x<=high:
            raise ValueError('Invalid actuator measurement')
    if not isinstance(value,dict) or value.get('schema_version')!=1:
        raise ValueError('Unknown actuator observation')
    for field in ('package_id','package_version','airframe'):text(value[field])
    if 'controller_id' in value:text(value['controller_id'])
    if 'mass_kg' in value:number(value['mass_kg'],.001,1e7)
    if 'manual_speed_limit_mps' in value:number(value['manual_speed_limit_mps'],1,200)
    for field in ('manual_operating_speed_mps','commanded_speed_mps'):
        if field in value:number(value[field],0,1e6)
    number(value['physics_time_s'],0,172800)
    for field in ('rotors','tilts','surfaces'):
        if not isinstance(value[field],dict) or len(value[field])>32:raise ValueError('Invalid actuator group')
        for key in value[field]:text(key)
    for rotor in value['rotors'].values():
        if set(rotor)!={'thrust_n','speed_radps','tilt_actual_rad'}:raise ValueError('Invalid rotor fields')
        number(rotor['thrust_n'],0,1e7);number(rotor['speed_radps'],0,10000)
        number(rotor['tilt_actual_rad'],-math.pi,math.pi)
    for tilt in value['tilts'].values():
        if not isinstance(tilt, dict) or tilt.keys() not in (_TILT, _TILT_WITH_RATE):
            raise ValueError('Invalid tilt fields')
        if tilt['rotor_id'] not in value['rotors']:raise ValueError('Unknown tilt target')
        number(tilt['command'],0,1);number(tilt['actual_rad'],-math.pi,math.pi)
        if 'target_rad' in tilt:
            number(tilt['target_rad'], -math.pi, math.pi)
            number(tilt['rate_radps'], -10000, 10000)
    for surface in value['surfaces'].values():
        if set(surface)!={'actual_rad'}:raise ValueError('Invalid surface fields')
        number(surface['actual_rad'],-math.pi,math.pi)
    if value['airframe']=='vtol-front-tiltrotor':
        front={'Prop_FL_actuator','Prop_FR_actuator'}
        rear={'Prop_RL_actuator','Prop_RR_actuator'}
        if set(value['rotors'])!=front|rear or len(value['tilts'])!=2 or {t['rotor_id'] for t in value['tilts'].values()}!=front:
            raise ValueError('Front tilt observation topology mismatch')
        if any(abs(value['rotors'][key]['tilt_actual_rad'])>1e-9 for key in rear):
            raise ValueError('Rear rotor observation must be vertical')
    return value
