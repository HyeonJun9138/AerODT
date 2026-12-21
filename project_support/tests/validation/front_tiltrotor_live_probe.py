"""Actual Physical HTTP publisher -> existing Live Twin sensor fusion, at 1x."""
import argparse
import asyncio
from dataclasses import asdict
import hashlib
import json
import math
from pathlib import Path
import sys
import time
import uvicorn

ROOT=Path(__file__).resolve().parents[3];sys.path.insert(0,str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
from user_application.apps.physical_uam.__main__ import create_app
from user_application.apps.web_dashboard.domains.uam.input.physical_input import PhysicalInput


async def run(args):
    logger=RunLogger(ROOT/'data/workspace','front_tiltrotor_live_twin',
        {'library_sha256':hashlib.sha256(args.library.read_bytes()).hexdigest(),
         'transport':'actual loopback HTTP','sensor_profile':'stochastic','duration_s':args.duration,
         'control_and_estimation_tests':'separate','port':args.port})
    app=create_app(args.flight_config,
        repeat=False,port=args.port,pilot_library=args.library,console_workspace=logger.run_dir/'console')
    server=uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=args.port,log_level='warning',access_log=False))
    serving=asyncio.create_task(server.serve());receiving=None
    feed=PhysicalInput(f'http://127.0.0.1:{args.port}',lambda:True,lambda:False,{})
    previous=();count=0;maximum_tilt=0.;errors=[];positions=[]
    try:
        while not server.started:
            if serving.done():await serving;raise RuntimeError('Publisher did not start')
            await asyncio.sleep(.05)
        receiving=asyncio.create_task(feed.run());started=time.monotonic()
        while time.monotonic()-started<args.duration:
            await asyncio.sleep(.5);now=time.time()
            entities=feed.entities(now,previous);previous=entities
            for entity in entities:
                obs=entity.actuator_observation
                if obs is None:continue
                packet=feed.records.read(entity.entity_id)['packet']
                measured=packet['sensors']['vehicle']['values']['actuator_observation']
                if obs.airframe!=args.expected_airframe:errors.append('wrong airframe')
                expected_visual='kp2a' if args.expected_airframe=='vtol-front-tiltrotor' else 'projectairsim_airtaxi'
                if entity.derivation!='estimated' or entity.visual_asset_id!=expected_visual:errors.append('wrong twin derivation/visual')
                for rotor in obs.rotors:
                    if abs(rotor.tilt_actual_rad-measured['rotors'][rotor.id]['tilt_actual_rad'])>1e-12:errors.append('actuator observation changed')
                    if args.expected_airframe=='vtol-front-tiltrotor' and '_R' in rotor.id and abs(rotor.tilt_actual_rad)>1e-12:errors.append('rear rotor tilted')
                    maximum_tilt=max(maximum_tilt,math.degrees(rotor.tilt_actual_rad))
                truth=dict(app.state.flight.truth)
                if truth:
                    dn=(entity.latitude_deg-truth['latitude_deg'])*111320
                    de=(entity.longitude_deg-truth['longitude_deg'])*111320*math.cos(math.radians(entity.latitude_deg))
                    dh=entity.altitude_m-truth['altitude_m'];positions.append((dn,de,dh))
                logger.log('observation','HTTP sensor packet and estimated Twin',data={
                    'packet':packet,'entity':asdict(entity),'validation_only_truth':truth})
                count+=1
            if app.state.flight.status['status']=='error':raise RuntimeError(app.state.flight.status['error'])
        counters=feed.records.counters()
        report={'samples':count,'maximum_observed_tilt_deg':maximum_tilt,'observation_errors':errors,
            'transport_counters':counters,'estimated_position_rmse_m':
                [math.sqrt(sum(p[k]**2 for p in positions)/len(positions)) for k in range(3)] if positions else None,
            'navigation_accuracy':'informational, stochastic sensor alignment; not flight-control acceptance',
            'pass':count>20 and maximum_tilt>45 and not errors and counters['rejected']==0}
        (logger.run_dir/'acceptance.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
        logger.finish('passed' if report['pass'] else 'failed')
        print('LIVE_TWIN_RUN='+str(logger.run_dir),flush=True);print(json.dumps(report),flush=True)
        return 0 if report['pass'] else 1
    except Exception as exc:
        logger.finish('failed',str(exc));print('FAILED_LIVE_TWIN_RUN='+str(logger.run_dir),flush=True);raise
    finally:
        if receiving:
            receiving.cancel();await asyncio.gather(receiving,return_exceptions=True)
        server.should_exit=True;await serving


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--library',type=Path,required=True)
    p.add_argument('--flight-config',type=Path,default=ROOT/'user_application/configs/physical_uam/front_tiltrotor_research.json')
    p.add_argument('--expected-airframe',choices=['vtol-front-tiltrotor','vtol-quad-tiltrotor'],default='vtol-front-tiltrotor')
    p.add_argument('--port',type=int,default=18772);p.add_argument('--duration',type=float,default=115)
    raise SystemExit(asyncio.run(run(p.parse_args())))
