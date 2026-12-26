"""Fly an isolated native pilot over the user's saved network and vertiports."""
from __future__ import annotations
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from communication.python.native_pilot import NativePilotLibrary, tuning_array
from data.python.aerodt.data.run_logger import RunLogger
from data.simulation.storage_layout import operator_workspace
from data.terrain.local_dem import LocalDem
from models.flight_schedule import read_schedule
from models.route_network import network
from models.vertiport_layout import generate_layout
from engine.simulation.decision_policy import validate
from engine.simulation.scenario_engine import ScenarioEngine
from solutions.aam.integrated_operations.mission.scenario_pilots import FlightPilot


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--library',type=Path,required=True)
    p.add_argument('--from-port',default='VP001');p.add_argument('--to-port',default='VP002')
    p.add_argument('--dem',type=Path);p.add_argument('--timeout',type=float,default=1800)
    p.add_argument('--observation-step',type=float,default=.04)
    p.add_argument('--speed',type=float,default=40.)
    p.add_argument('--run-name',default='front_tiltrotor_saved_route')
    args=p.parse_args();folder=operator_workspace(ROOT)/'simulation'
    if not .004<=args.observation_step<=.2:raise ValueError('Observation step must be .004 to .2 s')
    sources={name:(folder/(name+'.json')).read_bytes() for name in ['routes','vertiports']}
    definitions=json.loads(sources['vertiports'])['vertiports']
    ports=[dict(r,layout=generate_layout(r)) for r in definitions]
    raw=json.loads(sources['routes']);net=network(raw['nodes'],raw['links'],ports)
    header='flight_plan_id,aircraft_id,seat_capacity,passenger_count,origin_vertiport_id,destination_vertiport_id,departure_stand_id,departure_fato_id,arrival_stand_id,arrival_fato_id,off_block_time,touchdown_time,flight_status,scenario_date'
    row=f'FTROUTE,FT001,4,2,{args.from_port},{args.to_port},G1,F1,G1,F2,06:30:00,07:30:00,ready,2026-10-07'
    schedule=read_schedule(header+'\n'+row+'\n',vertiports=ports)
    if not 5<=args.speed<=55:raise ValueError('Research speed must be 5 to 55 m/s')
    policy=validate({'pilot':{'max_speed_mps':args.speed}})
    dem=LocalDem(args.dem) if args.dem else None
    engine=ScenarioEngine(schedule,vertiports=ports,network=net,policy=policy,
                          elevation=dem.sample if dem else None)
    flight=next(iter(engine.flights.values()));route=engine.route(flight)
    heading=next(r['heading_deg'] for r in ports if r['id']==args.from_port)
    pilot=FlightPilot(NativePilotLibrary(args.library),route,heading,policy['pilot'],tuning_array(policy['pilot']))
    metadata={'library_sha256':hashlib.sha256(args.library.read_bytes()).hexdigest(),
              'source_sha256':{k:hashlib.sha256(v).hexdigest() for k,v in sources.items()},
              'from_port':args.from_port,'to_port':args.to_port,'origin':pilot.origin,
              'pass_scope':'route completion only; evaluate_front_tiltrotor_mission.py checks stability and path accuracy',
              'waypoints':pilot.waypoints,'direct':route.direct,'speed_ceiling_mps':args.speed,
              'elevation':str(args.dem) if args.dem else 'existing engine deck fallback; no local DEM',
              'physics_step_s':.004,'observation_step_s':args.observation_step,
              'phases':[{'stage':x.stage,'points':[list(point) for point in x.points],'speed_mps':x.speed_mps} for x in route.phases]}
    logger=RunLogger(ROOT/'data/workspace',args.run_name,metadata)
    for name,body in sources.items():(logger.run_dir/(name+'.json')).write_bytes(body)
    (logger.run_dir/'route.json').write_text(json.dumps(metadata,indent=2),encoding='utf-8')
    print('ROUTE_RUN='+str(logger.run_dir),flush=True)
    try:
        for index in range(math.ceil(args.timeout/args.observation_step)):
            sample=pilot.advance(args.observation_step)
            # Snapshot reads the same native state; advance(0) does not integrate.
            s=pilot.native.advance(0)
            logger.log('observation','saved route physical observation',data={
                'state':list(s),'surfaces':sample['control_surface_deg'],
                'actuators':sample['actuator_observation'],'guidance':sample['guidance'],
                'geographic':{k:sample[k] for k in ['latitude_deg','longitude_deg','altitude_m','phase_index']}})
            if not all(math.isfinite(v) for v in s) or abs(s[8])>45 or abs(s[9])>45:
                raise RuntimeError('Actual mission left the research attitude envelope')
            if index%round(100/args.observation_step)==0:print(round(s[0],1),'WP',s[14],'speed',round(s[12],2),'pitch',round(s[8],2),'tilt',round(s[10],1),flush=True)
            if sample['done']:break
        result={'landed':bool(s[16] and s[13]),'elapsed_s':s[0],
                'final_state':list(s),'direct':route.direct,'waypoint_count':len(pilot.waypoints),
                'pass_scope':'completion only; see stability.json for mission acceptance'}
        result['pass']=result['landed'] and not route.direct
        logger.log('result','physical route completion',data=result)
        (logger.run_dir/'acceptance.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
        logger.finish('passed' if result['pass'] else 'failed');print(json.dumps(result),flush=True)
        return 0 if result['pass'] else 1
    except BaseException as exc:
        logger.finish('failed',str(exc) or type(exc).__name__);raise
    finally:
        pilot.close();engine.close()
        if dem:dem.close()


if __name__=='__main__':raise SystemExit(main())
