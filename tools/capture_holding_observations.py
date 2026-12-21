"""Read-only live/recorded hold observations for a reported aircraft."""
import argparse
import json
from pathlib import Path
import sys
import time
from urllib.request import urlopen

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
from data.simulation.storage_layout import operator_workspace

p=argparse.ArgumentParser()
p.add_argument('--aircraft',default='UAM0012')
p.add_argument('--seconds',type=float,default=45)
a=p.parse_args()
def get(path):
    with urlopen('http://127.0.0.1:8766/api/simulation/scenario/'+path,timeout=10) as reply:
        return json.load(reply)
status=get('status')
logger=RunLogger(ROOT/'data/workspace','holding_motion_diagnosis',{'aircraft':a.aircraft,'status':status,'scope':'Read-only native observations and existing recorder; no server control'})
print('HOLDING_DIAGNOSIS_RUN='+str(logger.run_dir),flush=True)
try:
    for name,path in [('aircraft','aircraft/'+a.aircraft),('track','aircraft/'+a.aircraft+'/track'),('pilots','pilots')]:
        (logger.run_dir/(name+'.json')).write_text(json.dumps(get(path),ensure_ascii=False,indent=2),encoding='utf-8')
    recording=operator_workspace(ROOT)/'simulation/scenarios'/status['date']/status['scenario_id']
    for name in ('tracks','events','diagnostics'):
        source=recording/(name+'.jsonl')
        selected=[]
        if source.is_file():
            with source.open(encoding='utf-8') as stream:
                for line in stream:
                    if a.aircraft not in line:continue
                    try:row=json.loads(line)
                    except json.JSONDecodeError:continue
                    selected.append(row)
        (logger.run_dir/(name+'_reported_aircraft.json')).write_text(json.dumps(selected,ensure_ascii=False,indent=1),encoding='utf-8')
        print(name,'selected',len(selected),flush=True)
    finish=time.monotonic()+a.seconds
    observations=0
    while time.monotonic()<finish:
        data=get('pilots')
        rows=[row for row in data['aircraft'] if row.get('holding') or row['aircraft_id']==a.aircraft]
        logger.log('observation','holding and reported aircraft',data={'simulation_time_s':data['time_s'],'states':rows})
        observations+=1
        time.sleep(1)
    logger.finish('completed')
    print('observations',observations,flush=True)
except BaseException as exc:
    logger.finish('failed',str(exc));raise
