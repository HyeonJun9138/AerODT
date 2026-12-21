"""Fly mixed quad/front-tilt aircraft through native fleet and facility decisions."""
import argparse
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[3];sys.path.insert(0,str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
from digital_twin.simulation.scenario_engine import ScenarioEngine
from digital_twin.simulation.decision_policy import validate
from project_support.tests.web_live.test_fato_assignment import multi_engine
from project_support.tests.web_live.test_scenario_engine import row,schedule_of
from project_support.tools.replay_arrival_authority import assert_unique_final_pad_owners
from user_application.uam_mission.scenario_pilots import ScenarioPilots
from user_application.uam_mission.vehicle_execution import VehiclePilotLibraries
from user_application.uam_mission.vertiport_operator import VertiportOperators
from digital_twin.model_library.vehicle_flight_models import for_aircraft


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--restrict',action='store_true')
    args=parser.parse_args();fixture,_=multi_engine()
    try:ports,network=list(fixture._vertiports.values()),fixture._network
    finally:fixture.close()
    # The quad is the 2-seat air taxi and the front tilt the 4-seat KP-2A since 2026-12-14 (the old 4 and 6).
    schedule=schedule_of(row('QUAD','A1','VP1','VP2','06:30:00',stand='G1',arrival_stand='G1',seats=2),
                         row('FRONT','A2','VP1','VP2','06:31:00',stand='G2',arrival_stand='G2',seats=4),vertiports=ports)
    policy=validate({});operators=VertiportOperators(ports)
    engine=ScenarioEngine(schedule,vertiports=ports,network=network,policy=policy,
        pilots=ScenarioPilots(VehiclePilotLibraries(ROOT),workers=2,policy=policy['pilot']),vertiport_operators=operators)
    logger=RunLogger(ROOT/'data/workspace','vehicle_binding_fleet',
        {'restricted':args.restrict,'schedule':schedule,'ports':ports,'network':network,'policy':policy})
    start=engine.time_s;blocked=None;released=False;cursor=0;held=set();seen={};both_airborne=False
    try:
        while engine.time_s-start<2400:
            engine.advance(engine.time_s+1.)
            assert_unique_final_pad_owners(engine.psu.clearances(kind='arrival',active_only=True))
            aircraft=list(engine.aircraft.values());both_airborne|=sum(a.airborne for a in aircraft)>=2
            if args.restrict and blocked is None and all(a.airborne for a in aircraft):
                for pad in operators.resource_ids('VP2','fato'):operators.set_operational_state('VP2','fato',pad,'closed',now_s=engine.time_s)
                blocked=engine.time_s
            if blocked is not None and not released and engine.time_s-blocked>=600:
                for pad in operators.resource_ids('VP2','fato'):operators.set_operational_state('VP2','fato',pad,'available',now_s=engine.time_s)
                released=True
            states=engine.states()
            for state in states:
                if state['holding']:held.add(state['aircraft_id'])
                obs=state.get('actuator_observation')
                if obs:
                    selected=for_aircraft(state['asset_id'])
                    assert (obs['package_id'],obs['package_version'],obs['controller_id'])==(selected.package_id,selected.package_version,selected.controller_id)
                    assert obs['mass_kg']==selected.mass_kg and len(obs['tilts'])==selected.tilt_count
                    if selected.tilt_count==2:
                        assert all(abs(obs['rotors'][key]['tilt_actual_rad'])<1e-12 for key in ('Prop_RL_actuator','Prop_RR_actuator'))
                    seen[state['aircraft_id']]=selected.reference()
                assert not state['pilot_failed'],engine.problems
            for event in engine.events[cursor:]:logger.log('mission_event',event['kind'],data=event)
            cursor=len(engine.events);logger.log('observation','mixed native fleet',data={'states':states})
            if int(engine.time_s-start)%100==0:print(round(engine.time_s-start),[(a.aircraft_id,a.phase) for a in aircraft],flush=True)
            if engine.summary()['flights_completed']==2:break
        touchdowns={e['flight_id'] for e in engine.events if e['kind']=='touchdown'}
        report={'summary':engine.summary(),'problems':engine.problems,'touchdowns':sorted(touchdowns),
                'models':seen,'holding_aircraft':sorted(held),'restriction_released':released,'both_airborne':both_airborne,
                'pass':touchdowns=={'QUAD','FRONT'} and len(seen)==2 and both_airborne and (not args.restrict or bool(held) and released)}
        (logger.run_dir/'acceptance.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
        logger.finish('passed' if report['pass'] else 'failed');print('FLEET_RUN='+str(logger.run_dir),flush=True)
        print(json.dumps(report),flush=True);return 0 if report['pass'] else 1
    except BaseException as exc:
        logger.finish('failed',str(exc));print('FAILED_FLEET_RUN='+str(logger.run_dir),flush=True);raise
    finally:engine.close()


if __name__=='__main__':raise SystemExit(main())
