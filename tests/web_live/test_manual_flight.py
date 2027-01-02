import pytest
pytestmark = pytest.mark.usefixtures("legacy_manual_model")

import math
import time
import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
from fastapi import FastAPI
from fastapi.testclient import TestClient
from communication.python.manual_runtime import ManualRuntime
from communication.web.domains.uam.manual_routes import create_manual_router,from_the_pad,heading_out,validate_command

class ManualFlightTests(unittest.TestCase):
 def test_airborne_station_wind_uses_the_same_aircraft_and_changes_its_motion(self):
  from solutions.aam.integrated_operations.mission.manual_flight import ManualFlight
  weather=dict(version=1,temperature_c=24.,pressure_hpa=1010.,wind_north_mps=0.,wind_east_mps=-1.,
               rain_mm_h=0.,snow_water_mm_h=0.)
  plan={'control_mode':'manual','legs':[{'path':[[127,37,30]]}],'request':{'flight_weather':weather},
        'totals':{'battery_start_pct':100},'vehicle':{'passengers':0,'capacity':4}}
  command={'throttle':.36,'roll':0,'pitch':0,'yaw':0,'flight_mode':'multirotor'}
  def fly(change):
   with TemporaryDirectory() as folder:
    runtime=ManualRuntime(flight_weather=weather)
    self.assertTrue(runtime.cockpit_wind)
    self.assertFalse(runtime.live_wind,'legacy practice API keeps the station immutable')
    flight=ManualFlight(plan,[127,37,30],runtime,Path(folder))
    try:
     flight.initialize_grounded()
     for _ in range(70):before=flight.step(command,12)
     self.assertTrue(before['airborne'])
     if plan['request'].get('wind_profile')=='natural':
      self.assertLess(before['wind_ned_mps'][1],0.)
      self.assertNotEqual(before['wind_ned_mps'][2],0.)
     if change:flight.change_wind(-4.,4.,'natural')
     first=flight.step(command,12)
     for _ in range(130):after=flight.step(command,12)
     if change:
      self.assertEqual(tuple(first['wind_ned_mps']),(0.,-1.,0.))
      north,east,_=after['wind_ned_mps']
      self.assertLess(north,0);self.assertGreater(east,0)
      flight.change_wind(0.,0.,'steady')
      fade=[math.hypot(*flight.step(command,10)['wind_ned_mps']) for _ in range(130)]
      self.assertAlmostEqual(fade[63],fade[0]*.5,delta=.05)
      self.assertEqual(fade[-1],0.)
      self.assertTrue(all(0.<=a-b<.09 for a,b in zip(fade,fade[1:])))
     return before['position'],first['time_s'],after['time_s'],after['velocity_ned_mps']
    finally:flight.close()
  stable,changed=fly(False),fly(True)
  self.assertEqual(stable[:3],changed[:3])
  self.assertGreater(math.dist(stable[-1],changed[-1]),.001)
  plan['request']['wind_profile']='natural'
  fly(False)

 def test_native_takeoff_direction_and_both_transitions(self):
  m=ManualRuntime()
  try:
   for _ in range(100):s=m.step(.36)
   self.assertLess(s[3],-15)
   for _ in range(500):s=m.step(.5,0,0,True)
   self.assertGreater(s[1],100);self.assertGreater(s[10],80)
   for _ in range(150):s=m.step(.2,0,0,False)
   self.assertLess(s[10],1);self.assertTrue(all(math.isfinite(x) for x in s))
  finally:m.close()
 def test_ground_taxi_braking_yaw_and_landing(self):
  for yaw in (-1,1):
   m=ManualRuntime()
   try:
    for _ in range(100):s=m.step(0,0,-1,yaw=yaw)
    self.assertGreater(s[1],2);self.assertGreater(s[7]*yaw,20);self.assertAlmostEqual(s[3],0)
    self.assertLessEqual(math.hypot(s[4],s[5]),3.001)
    for _ in range(100):s=m.step(0)
    self.assertLess(math.hypot(*s[4:7]),.01)
    for _ in range(100):s=m.step(.36)
    self.assertLess(s[3],-15)
    for _ in range(120):s=m.step(.2,.5,-.5,yaw=yaw)
    self.assertLess(abs(s[8]),7);self.assertLess(abs(s[9]),8)
    for _ in range(1000):s=m.step(0)
    self.assertAlmostEqual(s[3],0);self.assertLess(math.hypot(*s[4:7]),.01)
    self.assertAlmostEqual(s[8],0);self.assertAlmostEqual(s[9],0)
   finally:m.close()
 def test_ground_strafe_does_not_bank(self):
  m=ManualRuntime()
  try:
   for _ in range(80):s=m.step(0,1,0)
   self.assertGreater(s[2],2);self.assertAlmostEqual(s[3],0);self.assertAlmostEqual(s[9],0)
   for _ in range(160):s=m.step(0,-1,1)
   self.assertLess(s[1],-2);self.assertLessEqual(math.hypot(s[4],s[5]),3.001)
  finally:m.close()
 def test_bad_commands(self):
  for value in [float('nan'),float('inf'),True,-.1,1.1]:
   with self.assertRaises(ValueError):validate_command({'throttle':value,'roll':0,'pitch':0,'flight_mode':'multirotor'})
 def test_socket_steps_records_and_rejects_repeated_sequence(self):
  plan={'control_mode':'manual','legs':[{'path':[[127,37,30]]}],'totals':{'battery_start_pct':10},'vehicle':{'passengers':0,'capacity':4}}
  class Plans:
   def get(self,key):return {'plan':plan} if key=='test' else None
  with TemporaryDirectory() as directory:
   app=FastAPI();app.include_router(create_manual_router(Plans(),directory))
   with TestClient(app) as client:
    with client.websocket_connect('/api/simulation/manual') as ws:
     ws.send_json({'plan_id':'test','altitude_m':80});ready=ws.receive_json();self.assertEqual(ready['type'],'ready')
     self.assertIn('wind_v1',ready['capabilities'])
     change={'type':'wind','request_id':'wind-1','north_mps':-4,'east_mps':4,'profile':'natural'}
     ws.send_json(dict(change,east_mps=14));self.assertFalse(ws.receive_json()['accepted'])
     ws.send_json(change);ack=ws.receive_json()
     self.assertEqual((ack['type'],ack['request_id'],ack['accepted']),('wind_ack','wind-1',True))
     ws.send_json({'type':'keepalive'});self.assertEqual(ws.receive_json()['type'],'alive')
     time.sleep(.05);cmd={'sequence':1,'throttle':.36,'roll':0,'pitch':0,'flight_mode':'multirotor'};ws.send_json(cmd);state=ws.receive_json();self.assertGreater(state['sample']['time_s'],0)
     self.assertIn('wind_ned_mps',state['sample'])
     ws.send_json(cmd);self.assertEqual(ws.receive_json()['type'],'error')
   logs=list(Path(directory).glob('logs/runs/*/events.jsonl'));self.assertEqual(len(logs),1);self.assertIn('battery_low',logs[0].read_text(encoding='utf-8'))
 def test_a_flight_without_passengers_begins_on_the_fato(self):
  gate,pad,out=[127.0,37.0,30],[127.001,37.0,30],[127.001,37.01,330]
  plan={'legs':[{'stage':'taxi_out','path':[gate,pad]},{'stage':'takeoff','path':[pad,[*pad[:2],60]]},{'stage':'climb','path':[[*pad[:2],60],out]}]}
  self.assertAlmostEqual(heading_out(plan),90,places=3)
  begun=from_the_pad(plan)
  self.assertEqual([leg['stage'] for leg in begun['legs']],['takeoff','climb']);self.assertEqual(len(plan['legs']),3)
  self.assertAlmostEqual(heading_out(begun),0,places=3)
  self.assertIs(from_the_pad(begun),begun)
if __name__=='__main__':unittest.main()
