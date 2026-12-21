from copy import deepcopy
from dataclasses import asdict,FrozenInstanceError
import math
import pytest
from communication.external.actuator_observation import validate_actuator_observation
from communication.external.physical_uam import validate_packet
from digital_twin.live_twin.domains.uam.sensor_fusion import estimate
from project_support.tests.web_live.test_physical_uam import packet,record


def observation():
    ids=['Prop_FL_actuator','Prop_FR_actuator','Prop_RL_actuator','Prop_RR_actuator']
    return dict(schema_version=1,package_id='front_tiltrotor_uam',package_version='0.1.0',
        airframe='vtol-front-tiltrotor',physics_time_s=80.,
        rotors={key:dict(thrust_n=1000.,speed_radps=120.,tilt_actual_rad=(.7 if '_F' in key else 0.)) for key in ids},
        tilts={key.replace('_actuator','_tilt_actuator'):dict(rotor_id=key,command=.8,actual_rad=.7) for key in ids[:2]},
        surfaces={'Elevator_actuator':dict(actual_rad=.1)})


def test_measured_actuators_reach_immutable_twin_without_replacing_navigation_estimation():
    p=packet();raw=observation();p['sensors']['vehicle']['values']['actuator_observation']=raw
    validate_packet(p,1000.1);entity=estimate(record(p),1000.2)
    assert entity.derivation=='estimated' and entity.visual_asset_id=='kp2a'
    assert entity.actuator_observation.physics_time_s==80
    assert entity.actuator_observation.rotors[2].tilt_actual_rad==0
    assert entity.actuator_observation.tilts[0].command==.8
    assert entity.actuator_observation.tilts[0].actual_rad==.7
    assert entity.actuator_observation.tilts[0].rate_radps is None
    raw['rotors']['Prop_FL_actuator']['tilt_actual_rad']=0
    assert entity.actuator_observation.rotors[0].tilt_actual_rad==.7
    with pytest.raises(FrozenInstanceError):entity.actuator_observation.physics_time_s=0
    assert len(asdict(entity)['actuator_observation']['rotors'])==4


def test_signed_hinge_rates_and_targets_reach_the_immutable_twin():
    p = packet()
    raw = observation()
    front = raw['tilts']['Prop_FL_tilt_actuator']
    front.update(target_rad=.6, rate_radps=-.15)
    p['sensors']['vehicle']['values']['actuator_observation'] = raw
    validate_packet(p, 1000.1)
    hinge = estimate(record(p), 1000.2).actuator_observation.tilts[0]
    front['rate_radps'] = .2
    assert (hinge.actual_rad, hinge.target_rad, hinge.rate_radps) == (.7, .6, -.15)


def test_conventional1600_keeps_four_measured_tilts_and_uses_its_quad_visual():
    p=packet();raw=observation()
    raw.update(package_id='aerodt.vehicle.air.tiltrotor_uam.conventional1600',airframe='vtol-quad-tiltrotor',mass_kg=1600)
    for key,value in raw['rotors'].items():
        value['tilt_actual_rad']=.7
        raw['tilts'][key.replace('_actuator','_tilt_actuator')]=dict(rotor_id=key,command=.8,actual_rad=.7)
    p['sensors']['vehicle']['values']['actuator_observation']=raw
    validate_packet(p,1000.1);entity=estimate(record(p),1000.2)
    assert entity.visual_asset_id=='projectairsim_airtaxi' and entity.derivation=='estimated'
    assert len(entity.actuator_observation.tilts)==4
    assert all(rotor.tilt_actual_rad==.7 for rotor in entity.actuator_observation.rotors)


@pytest.mark.parametrize('mutate',[
    lambda x:x.update(schema_version=99),
    lambda x:x['rotors']['Prop_RL_actuator'].update(tilt_actual_rad=.1),
    lambda x:x['rotors']['Prop_FR_actuator'].update(speed_radps=float('nan')),
    lambda x:x['tilts']['Prop_FL_tilt_actuator'].update(rotor_id='Prop_RL_actuator'),
    lambda x:x['tilts']['Prop_FL_tilt_actuator'].update(command=2),
    lambda x:x['tilts']['Prop_FL_tilt_actuator'].update(rate_radps=1.),
    lambda x:x['tilts']['Prop_FL_tilt_actuator'].update(target_rad=4., rate_radps=1.),
    lambda x:x['tilts']['Prop_FL_tilt_actuator'].update(target_rad=.6, rate_radps=float('nan')),
    lambda x:x['tilts']['Prop_FL_tilt_actuator'].update(target_rad=.6, rate_radps=True),
    lambda x:x['rotors'].pop('Prop_RR_actuator')])
def test_invalid_individual_actuator_measurements_are_rejected(mutate):
    raw=observation();mutate(raw)
    with pytest.raises(ValueError):validate_actuator_observation(raw)
