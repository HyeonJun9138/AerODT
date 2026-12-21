"""Independent repeated P0 design screens, keeping native results separate."""
from concurrent.futures import ProcessPoolExecutor, as_completed
from dataclasses import asdict
from pathlib import Path
import hashlib
import json
import sys
import time

ROOT=Path(__file__).resolve().parents[2];sys.path.insert(0,str(ROOT))
from project_support.vertiport_capacity_study.capacity_model import Config, ReservationStudy, write_csv, self_check, LAYOUTS
from data.python.aerodt.data.run_logger import RunLogger
OUT=ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'

def run_one(c):
    result=ReservationStudy(c).run()
    result['configuration_key']=hashlib.sha256(json.dumps(asdict(c),sort_keys=True).encode()).hexdigest()[:16]
    return result

def main():
    seen={}; groups=[]
    def add(group,label,c):
        key=json.dumps(asdict(c),sort_keys=True)
        seen[key]=c
        groups.append({'group':group,'label':label,'configuration_key':hashlib.sha256(key.encode()).hexdigest()[:16]})
    for layout in LAYOUTS:
        for demand in (15,30,45,60,75,90):
            for seed in range(2001,2021):
                add('service_screen',layout,Config(layout=layout,sectors=4,demand_mov_h=demand,seed=seed))
    interventions=[('base',{'layout':'fan'}),('stands16',{'layout':'fan','stands':16}),
        ('turn6min',{'layout':'fan','turn_s':360}),('ideal_shared',{'layout':'compact_independent'})]
    disturbances=[('balanced',{}),('direction80',{'demand_peak_share':.8}),('turn_cv06',{'turn_cv':.6})]
    for name,changes in interventions:
        for condition,other in disturbances:
            for demand in (60,90,120):
                for seed in range(2001,2021):
                    add('intervention',name+'_'+condition,Config(**changes,**other,sectors=4,demand_mov_h=demand,seed=seed))
    out=OUT/'reservation';out.mkdir(exist_ok=True)
    logger=RunLogger(ROOT/'data/workspace','uam_traffic_reservation_study',
        {'unique_runs':len(seen),'seeds':list(range(2001,2021)),
         'model':'P0 continuous-time paired-visit resource reservation, no aircraft dynamics',
         'source':'project_support/vertiport_capacity_study/capacity_model.py'})
    started=time.perf_counter(); rows=[]
    write_csv(out/'groups.csv',groups)
    (out/'validation.json').write_text(json.dumps(self_check(),ensure_ascii=False,indent=2),encoding='utf-8')
    with ProcessPoolExecutor(max_workers=2) as pool:
        jobs=[pool.submit(run_one,c) for c in seen.values()]
        for future in as_completed(jobs):
            row=future.result();rows.append(row)
            logger.log('reservation_result','P0 independent repetition',data=row)
            if len(rows)%100==0:
                write_csv(out/'runs.csv',rows)
                print('RESERVATION',len(rows),'/',len(seen),round(time.perf_counter()-started,1),flush=True)
    write_csv(out/'runs.csv',rows)
    detail=ReservationStudy(Config(layout='fan',demand_mov_h=90,seed=2001)).run(True)
    write_csv(out/'example_visits.csv',detail[1])
    write_csv(out/'example_calendars.csv',[{'resource':k,'start_s':a,'end_s':b}
        for k,v in detail[2].items() for a,b in zip(v.starts,v.ends)])
    result={'unique_runs':len(rows),'prior_runs':4640,'wall_s':time.perf_counter()-started,'run_id':logger.run_id}
    (out/'result.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    logger.finish('completed');print('RESERVATION_COMPLETE',result,flush=True)

if __name__=='__main__': main()
