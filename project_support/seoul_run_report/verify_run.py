"""Frozen-evidence invariants and a separately identified current native smoke test."""
from pathlib import Path
import json,csv,hashlib,sys,subprocess,os
from collections import Counter
ROOT=Path(__file__).resolve().parents[2];sys.path.insert(0,str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
OUT=ROOT/'data/workspace/documents/20261009_seoul_run_report'
def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        while b:=f.read(4194304):h.update(b)
    return h.hexdigest()
def main():
    manifest=json.loads((OUT/'inputs/manifest.json').read_text(encoding='utf-8'))
    for item in manifest['files']:
        p=OUT/'inputs'/item['file'];assert p.stat().st_size==item['bytes'] and digest(p)==item['sha256']
        if '::' not in item['source']:assert digest(ROOT/item['source'])==item['sha256']
    with (OUT/'tables/flights.csv').open(encoding='utf-8-sig',newline='') as f:rows=list(csv.DictReader(f))
    s=json.loads((OUT/'summary.json').read_text(encoding='utf-8'));q=json.loads((OUT/'qa/data_validation.json').read_text(encoding='utf-8'))
    assert Counter(r['outcome'] for r in rows)=={'GATE 완료':1768,'접지 후 대기':5,'공중 미완료':13,'미출발':178}
    assert s['arrival_delay_s']['n']==1772 and s['trajectory']['rows']==2643835
    assert q['csv_event_checks']==7487 and not q['csv_event_mismatches'] and not q['procedure_event_violations']
    assert s['source_minimum_pair']['aircraft_ids']==s['trajectory']['rounded_minimum']['aircraft']
    assert abs(s['source_minimum_pair']['minimum_3d']['distance_m']-s['trajectory']['rounded_minimum']['distance_3d_m'])<.03
    result={'status':'passed','frozen_files_hash_verified':len(manifest['files']),'original_files_unchanged':True,'event_csv_checks':7487,
        'flight_outcomes_verified':1964,'trajectory_rows_verified':2643835,'minimum_pair_reproduced_with_rounding':True,
        'source_report':str(OUT),'operational_verdict':'Incomplete day plan, unresolved holds, proximity and energy limitations.'}
    (OUT/'qa/integrity_validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    logger=RunLogger(ROOT/'data/workspace','seoul_report_validation',result)
    dll=ROOT/'project_support/build/aerodt/windows-release/bin/vehicle_models/aerodt_uam_pilot_conventional1600.dll'
    env=os.environ.copy();env['AERODT_UAM_PILOT_LIBRARY']=str(dll)
    command=[sys.executable,'-m','pytest','project_support/tests/validation/test_final_arrival_authority_native.py','-q','-p','no:cacheprovider','--junitxml='+str(logger.run_dir/'native.xml')]
    p=subprocess.run(command,cwd=ROOT,env=env,capture_output=True,text=True,encoding='utf-8',errors='replace')
    (logger.run_dir/'native.txt').write_text(p.stdout+'\n'+p.stderr,encoding='utf-8')
    check={'command':command,'returncode':p.returncode,'run_id':logger.run_id,'dll_sha256':digest(dll),
        'scope':'Current final-arrival authority native test only; not a rerun or validation of the historical full-day result.'}
    (OUT/'qa/native_toolchain_check.json').write_text(json.dumps(check,ensure_ascii=False,indent=2),encoding='utf-8')
    logger.log('verification','Frozen evidence and separate current native authority test',data=check);logger.finish('completed' if p.returncode==0 else 'failed')
    print(json.dumps(check,ensure_ascii=False));print(p.stdout[-1500:])
if __name__=='__main__':main()
