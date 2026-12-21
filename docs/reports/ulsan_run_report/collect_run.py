"""Freeze the user's paused Ulsan run without issuing simulation controls."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib
import json
import shutil
import sys
import urllib.request

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
OUT=ROOT/'data/workspace/documents/20261008_ulsan_run_report'
SCENARIO='9d3eee8b8683bfc1-358709'
SOURCE=ROOT/'data/workspace/simulation/scenarios/2026-10-07'/SCENARIO

def main():
    if (OUT/'inputs/manifest.json').exists():
        raise FileExistsError('Frozen inputs already exist; choose a new report directory for a new collection.')
    inputs=OUT/'inputs';inputs.mkdir(parents=True,exist_ok=True)
    logger=RunLogger(ROOT/'data/workspace','ulsan_run_report_collection',{'scenario_id':SCENARIO,'mode':'read_only_no_simulation_control'})
    records=[]
    def get(path,name):
        with urllib.request.urlopen('http://127.0.0.1:8766'+path,timeout=90) as response:raw=response.read()
        (inputs/name).write_bytes(raw)
        records.append({'source':path,'file':name,'bytes':len(raw),'sha256':hashlib.sha256(raw).hexdigest()})
        print('API',name,len(raw),flush=True)
        return json.loads(raw)
    before=get('/api/simulation/scenario/status','status_before.json')
    assert before['scenario_id']==SCENARIO and before['state']=='paused',before
    for endpoint,name in [('scenario','description'),('scenario/vertiports','facility_status'),('scenario/pilots','pilot_status'),('scenario/holds','holds'),('analysis','analysis')]:
        get('/api/simulation/'+endpoint,name+'.json')
    rows=[]
    for page in range(1,13):
        data=get(f'/api/simulation/analysis/sorties?page={page}&page_size=100',f'sorties_{page:02}.json')
        rows.append(data)
    get('/api/simulation/analysis/diagnostics/export','diagnostics_export.json')
    def copy(source,name):
        dest=inputs/name;dest.parent.mkdir(parents=True,exist_ok=True)
        digest=hashlib.sha256();size=0
        with source.open('rb') as src,dest.open('wb') as dst:
            while chunk:=src.read(4*1024*1024):dst.write(chunk);digest.update(chunk);size+=len(chunk)
        records.append({'source':source.relative_to(ROOT).as_posix(),'file':name,'bytes':size,'sha256':digest.hexdigest()})
        print('COPY',name,size,flush=True)
    for p in sorted(SOURCE.iterdir()):
        if p.is_file():copy(p,'recording/'+p.name)
    for p in (ROOT/'data/workspace/logs/runs/20261007T115653Z-466d8210').iterdir():
        if p.is_file():copy(p,'proximity/'+p.name)
    for name in ['vertiports.json','routes.json']:
        copy(ROOT/'data/workspace/simulation'/name,name)
    prior=ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'
    copy(prior/'inputs/saved_ulsan_schedule.csv','saved_ulsan_schedule.csv')
    copy(prior/'inputs/operating_snapshot.json','saved_operating_snapshot.json')
    after=get('/api/simulation/scenario/status','status_after.json')
    assert before['scenario_id']==after['scenario_id'] and before['time_s']==after['time_s']
    assert before['recording']==after['recording']
    manifest={'scenario_id':SCENARIO,'collection_run_id':logger.run_id,'captured_utc':datetime.now(timezone.utc).isoformat(),'stable_paused_snapshot':True,'source_state':before,'files':records}
    (inputs/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
    logger.log('snapshot','Paused Ulsan original inputs copied',data={'records':len(records),'output':str(OUT),'simulation_seconds':before['time_s']})
    logger.finish('completed')
    print('COLLECTION_COMPLETE',logger.run_id,flush=True)

if __name__=='__main__':main()
