"""Validate frozen evidence and keep a separate native toolchain check."""
from pathlib import Path
from collections import Counter
import csv,json,hashlib,os,subprocess,sys,zipfile
ROOT=Path(__file__).resolve().parents[2];sys.path.insert(0,str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
OUT=ROOT/'data/workspace/documents/20261008_ulsan_run_report'
def main():
    s=json.loads((OUT/'summary.json').read_text(encoding='utf-8'))
    manifest=json.loads((OUT/'inputs/manifest.json').read_text(encoding='utf-8'))
    for item in manifest['files']:
        p=OUT/'inputs'/item['file'];h=hashlib.sha256();n=0
        with p.open('rb') as f:
            while b:=f.read(4*1024*1024):h.update(b);n+=len(b)
        assert n==item['bytes'] and h.hexdigest()==item['sha256'],p
    with (OUT/'tables/flights.csv').open(encoding='utf-8-sig',newline='') as f:rows=list(csv.DictReader(f))
    assert Counter(r['outcome'] for r in rows)=={'GATE 완료':1030,'미출발':97,'공중 미완료':8,'접지 후 대기':6}
    assert sum(int(r['passengers']) for r in rows)==6288
    for r in rows:
        if r['actual_departure_s']!='':assert abs(float(r['off_delay_s'])-(float(r['actual_departure_s'])-float(r['planned_departure_s'])))<1e-6
        if r['actual_arrival_s']!='':assert abs(float(r['touch_delay_s'])-(float(r['actual_arrival_s'])-float(r['planned_arrival_s'])))<1e-6
    assert not s['geometry_changed_ports']
    design=json.loads((OUT/'inputs/design_figure_snapshot.json').read_text())
    environment=json.loads((OUT/'environment.json').read_text())
    source_ports={r['id']:r for r in design['ports']}
    for p in environment['ports']:
        previous=source_ports[p['id']]
        for key in ['latitude','longitude','heading_deg','pattern','gates','fatos','platform_height_m','vehicle_d_m']:
            assert p[key]==previous[key],(p['id'],key)
    assert abs(s['source_minimum_pair']['minimum_3d']['distance_m']-s['trajectory']['rounded_minimum']['distance_3d_m'])<.02
    validation={'status':'passed','input_files_hash_verified':len(manifest['files']),'flight_outcomes_verified':1141,'raw_events':216510,'raw_tracks':s['trajectory']['rows'],'geometry_verified_facilities':10,'minimum_independently_reproduced_with_rounding':True,'operational_verdict':'unresolved stalls, proximity and energy limitations'}
    (OUT/'qa/integrity_validation.json').write_text(json.dumps(validation,ensure_ascii=False,indent=2),encoding='utf-8')
    logger=RunLogger(ROOT/'data/workspace','ulsan_report_validation',validation)
    env=os.environ.copy();env['AERODT_UAM_PILOT_LIBRARY']=str(ROOT/'project_support/build/aerodt/windows-release/bin/vehicle_models/aerodt_uam_pilot_conventional1600.dll')
    command=[sys.executable,'-m','pytest','project_support/tests/validation/test_final_arrival_authority_native.py','-q','-p','no:cacheprovider','--junitxml='+str(logger.run_dir/'native.xml')]
    p=subprocess.run(command,cwd=ROOT,env=env,capture_output=True,text=True,encoding='utf-8',errors='replace')
    (logger.run_dir/'native.txt').write_text(p.stdout+'\n'+p.stderr,encoding='utf-8')
    result={'command':command,'returncode':p.returncode,'run_id':logger.run_id,'purpose':'Separate current native authority smoke test, not a rerun or proof of the original 1141-flight operation.'}
    (OUT/'qa/native_toolchain_check.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    logger.log('validation','Frozen source integrity and separate native authority check',data=result);logger.finish('completed' if p.returncode==0 else 'failed')
    print(json.dumps(result,ensure_ascii=False));print(p.stdout[-1300:])
if __name__=='__main__':main()
