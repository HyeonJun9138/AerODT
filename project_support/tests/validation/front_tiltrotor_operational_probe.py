"""Two actual native pilots through existing fleet, PSU and vertiport decisions."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[3];sys.path.insert(0,str(ROOT))
from communication.python.native_pilot import NativePilotLibrary
from data.python.aerodt.data.run_logger import RunLogger
from digital_twin.simulation.scenario_engine import ScenarioEngine
from digital_twin.simulation.decision_policy import validate
from project_support.tests.web_live.test_fato_assignment import multi_engine
from project_support.tests.web_live.test_scenario_engine import row,schedule_of
from project_support.tools.replay_arrival_authority import assert_unique_final_pad_owners
from user_application.uam_mission.scenario_pilots import ScenarioPilots
from user_application.uam_mission.vertiport_operator import VertiportOperators


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--library',type=Path,required=True);parser.add_argument('--restrict',action='store_true')
    args=parser.parse_args();fixture,_=multi_engine()
    try:ports,network=list(fixture._vertiports.values()),fixture._network
    finally:fixture.close()
    schedule=schedule_of(row('FT1','A1','VP1','VP2','06:30:00',stand='G1',arrival_stand='G1'),
                         row('FT2','A2','VP1','VP2','06:31:00',stand='G2',arrival_stand='G2'),vertiports=ports)
    policy=validate({'pilot':{'max_speed_mps':40.}});operators=VertiportOperators(ports)
    engine=ScenarioEngine(schedule,vertiports=ports,network=network,policy=policy,
        pilots=ScenarioPilots(NativePilotLibrary(args.library),workers=2,policy=policy['pilot']),vertiport_operators=operators)
    logger=RunLogger(ROOT/'data/workspace','front_tiltrotor_fleet',
        {'library_sha256':hashlib.sha256(args.library.read_bytes()).hexdigest(),'restricted':args.restrict,
         'schedule':schedule,'ports':ports,'network':network,'policy':policy})
    start=engine.time_s;blocked=None;released=False;cursor=0;held=set();max_tilt={};both_airborne=False
    try:
        while engine.time_s-start<2400:
            engine.advance(engine.time_s+1.)
            assert_unique_final_pad_owners(engine.psu.clearances(kind='arrival',active_only=True))
            aircraft=list(engine.aircraft.values());both_airborne|=sum(a.airborne for a in aircraft)>=2
            if args.restrict and blocked is None and all(a.airborne for a in aircraft):
                for pad in operators.resource_ids('VP2','fato'):
                    operators.set_operational_state('VP2','fato',pad,'closed',now_s=engine.time_s)
                blocked=engine.time_s;logger.log('facility_restricted','VP2 all FATO closed',data={'time_s':blocked})
            if blocked is not None and not released and engine.time_s-blocked>=600:
                for pad in operators.resource_ids('VP2','fato'):
                    operators.set_operational_state('VP2','fato',pad,'available',now_s=engine.time_s)
                released=True;logger.log('facility_reopened','VP2 available',data={'time_s':engine.time_s})
            for a in aircraft:
                if a.phase.startswith('hold'):held.add(a.aircraft_id)
                max_tilt[a.aircraft_id]=max(max_tilt.get(a.aircraft_id,0),a.telemetry.get('tilt_deg',0))
                if a.airborne and (abs(a.telemetry.get('pitch_deg',0))>45 or abs(a.telemetry.get('roll_deg',0))>45):
                    raise RuntimeError('Native flight attitude left research envelope')
                if a.failed:raise RuntimeError(str(engine.problems))
            for event in engine.events[cursor:]:logger.log('mission_event',event['kind'],data=event)
            cursor=len(engine.events)
            logger.log('observation','fleet state',data={'states':engine.states()})
            if int(engine.time_s-start)%100==0:print(round(engine.time_s-start),[(a.aircraft_id,a.phase) for a in aircraft],flush=True)
            if engine.summary()['flights_completed']==2:break
        touchdowns={e['flight_id'] for e in engine.events if e['kind']=='touchdown'}
        report={'summary':engine.summary(),'problems':engine.problems,'touchdowns':sorted(touchdowns),
                'holding_aircraft':sorted(held),'restriction_released':released,'both_airborne':both_airborne,'maximum_tilt_deg':max_tilt,
                'pass':touchdowns=={'FT1','FT2'} and both_airborne and (not args.restrict or bool(held) and released)}
        (logger.run_dir/'acceptance.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
        logger.finish('passed' if report['pass'] else 'failed');print('FLEET_RUN='+str(logger.run_dir),flush=True)
        print(json.dumps(report),flush=True);return 0 if report['pass'] else 1
    except Exception as exc:
        logger.finish('failed',str(exc));print('FAILED_FLEET_RUN='+str(logger.run_dir),flush=True);raise
    finally:engine.close()


if __name__=='__main__':raise SystemExit(main())
