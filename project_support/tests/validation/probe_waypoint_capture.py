"""Replay an observed failed mission with native physics, preserving its route order."""
import argparse
import copy
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[3];sys.path.insert(0,str(ROOT))
from communication.python.native_pilot import NativePilotLibrary,tuning_array
from data.python.aerodt.data.run_logger import RunLogger
from digital_twin.model_library.flight_schedule import read_schedule
from digital_twin.model_library.route_network import network
from digital_twin.model_library.vertiport_layout import generate_layout
from digital_twin.simulation.decision_policy import validate
from digital_twin.simulation.scenario_engine import ScenarioEngine
from user_application.uam_mission.scenario_pilots import FlightPilot


def prepare(diagnosis,departure_fato=None,model=None):
    source=diagnosis/'failed_flight.json'
    if not source.is_file():source=diagnosis/'flight.json'
    observed=json.loads(source.read_text(encoding='utf-8'))
    flight=copy.deepcopy(observed['flight'])
    if departure_fato:
        flight['departure_fato']=departure_fato
        flight['route_path'][0]=f"fato:{flight['origin']}:{departure_fato}"
    folder=ROOT/'data/workspace/simulation'
    definitions=json.loads((folder/'vertiports.json').read_text(encoding='utf-8'))['vertiports']
    ports=[dict(p,layout=generate_layout(p)) for p in definitions]
    source=json.loads((folder/'routes.json').read_text(encoding='utf-8'))
    net=network(source['nodes'],source['links'],ports)
    header='flight_plan_id,aircraft_id,seat_capacity,passenger_count,origin_vertiport_id,destination_vertiport_id,departure_stand_id,departure_fato_id,arrival_stand_id,arrival_fato_id,off_block_time,touchdown_time,flight_status,scenario_date'
    row=f"{flight['flight_id']},{flight['aircraft_id']},{flight['seats']},{flight['passengers']},{flight['origin']},{flight['destination']},{flight['departure_stand']},{flight['departure_fato']},{flight['arrival_stand']},{flight['arrival_fato']},06:30:00,07:30:00,ready,2026-10-07"
    schedule=read_schedule(header+'\n'+row+'\n',vertiports=ports)
    schedule['flights'][0].update(flight)
    policy=validate({})
    engine=ScenarioEngine(schedule,vertiports=ports,network=net,policy=policy)
    active=dict(flight,departure_fato=departure_fato or flight['departure_fato'])
    if model=='front_tilt1600':active['asset_id']='kp2a'
    route=engine.route(active)
    ground=next(p for p in route.phases if p.stage=='gate_out')
    heading=ground.at_fraction(1)[3]
    return engine,route,heading,policy['pilot'],active


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--diagnosis',type=Path,required=True)
    p.add_argument('--library',type=Path,required=True)
    p.add_argument('--departure-fato',default='F3')
    p.add_argument('--model',choices=['quad_tilt1600','front_tilt1600'],default='quad_tilt1600')
    p.add_argument('--legacy-speed-policy',action='store_true')
    p.add_argument('--timeout',type=float,default=4200)
    p.add_argument('--observation-step',type=float,default=.5)
    p.add_argument('--run-name',default='waypoint_capture_replay')
    args=p.parse_args()
    engine,route,heading,policy,flight=prepare(args.diagnosis,args.departure_fato,args.model)
    if args.legacy_speed_policy:route.flight_model=None
    pilot=FlightPilot(NativePilotLibrary(args.library),route,heading,policy,tuning_array(policy))
    logger=RunLogger(ROOT/'data/workspace',args.run_name,{
        'flight':flight,'heading':heading,'origin':pilot.origin,'waypoints':pilot.waypoints,
        'policy':policy,'flight_model':route.flight_model,'timeout_s':pilot.timeout,
        'library':str(args.library),'library_sha256':hashlib.sha256(args.library.read_bytes()).hexdigest(),
        'phases':[{'stage':s.stage,'points':s.points,'speed_mps':s.speed_mps,'detail':s.detail} for s in route.phases],
        'scope':'Isolated route, no injected traffic or PSU hold, original physical time integration.'})
    print('CAPTURE_RUN='+str(logger.run_dir),flush=True)
    previous=-1;first={};max_bank=0.;max_pitch=0.;sample=None
    result={'pass':False,'error':None}
    try:
        for i in range(math.ceil(args.timeout/args.observation_step)):
            sample=pilot.advance(args.observation_step)
            state=pilot.native.advance(0);index=int(state[14]);first.setdefault(str(index),state[0])
            max_bank=max(max_bank,abs(state[9]));max_pitch=max(max_pitch,abs(state[8]))
            logger.log('observation','native waypoint capture',data={'state':state,'sample':sample})
            if index!=previous or i%round(200/args.observation_step)==0:
                print(round(state[0],1),'WP',index,'speed',round(state[12],2),'tilt',round(state[10],1),flush=True)
                previous=index
            if sample['done']:
                result['pass']=bool(state[13]);break
    except (RuntimeError,ValueError) as exc:result['error']=str(exc)
    finally:
        state=pilot.native.advance(0)
        result.update(elapsed_s=state[0],waypoint_index=int(state[14]),waypoints=len(pilot.waypoints),
            first_reached_at=first,max_bank_deg=max_bank,max_pitch_deg=max_pitch,last_state=state,
            grounded=bool(state[13]),done=bool(state[16]))
        logger.log('result','waypoint capture replay outcome',data=result)
        (logger.run_dir/'result.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
        logger.finish('passed' if result['pass'] else 'failed',result['error'])
        pilot.close();engine.close()
    print(json.dumps(result),flush=True)
    return 0 if result['pass'] else 1


if __name__=='__main__':raise SystemExit(main())
