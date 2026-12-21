"""Check the report's evidence against independent raw event records."""
from pathlib import Path
import csv,json,hashlib,itertools,math
from collections import Counter

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'
def read(path):
    with path.open(encoding='utf-8-sig',newline='') as f:return list(csv.DictReader(f))
def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def main():
    cases=read(OUT/'tables/native_cases.csv');flights=read(OUT/'tables/native_flights.csv')
    expected={(r,i,c,s) for r in ('seoul','ulsan') for i in (30,120,240)
        for c in ('normal','single_closure','all_closure','geometry_guard') for s in (2001,2002,2003)}
    expected|={('seoul',i,c,s) for i in (30,120,240)
        for c in ('approach_single_closure','approach_all_closure') for s in (2001,2002,2003)}
    actual={(r['region'],int(r['interval_s']),r['condition'],int(r['seed'])) for r in cases}
    assert len(cases)==len(actual)==90 and actual==expected
    assert len({r['run_id'] for r in cases})==90
    assert len(flights)==720 and len({(r['case'],r['flight_id']) for r in flights})==720
    event_checks=0;normalized=[]
    for case in cases:
        name=case['case'];part=[r for r in flights if r['case']==name]
        run=ROOT/'data/workspace/logs/runs'/case['run_id']
        raw=json.loads((run/'result.json').read_text(encoding='utf-8'))
        assert raw['horizon_s']==3600 and raw['simulated_s']<=3600
        assert int(case['direct_flights'])==0
        if case['condition'].startswith('approach_'):
            assert int(case['pending_arrivals_at_closure'])>=1
        if 'closure' in case['condition']:
            assert case['closure_time_s'] and case['reopened']=='True'
        events={}
        for line in (run/'events.jsonl').open(encoding='utf-8'):
            e=json.loads(line)
            if e['event']=='mission_event':
                e=e['data'];fid=e.get('flight_id');kind=e['kind']
                if fid and kind in ('off_block','takeoff','touchdown','in_block'):
                    assert (fid,kind) not in events,(name,fid,kind)
                    events[(fid,kind)]=float(e['time_s'])
        for f in part:
            for col,kind in [('actual_off_s','off_block'),('takeoff_s','takeoff'),('touchdown_s','touchdown'),('completed_s','in_block')]:
                observed=events.get((f['flight_id'],kind))
                assert (f[col]=='')==(observed is None),(name,f['flight_id'],col)
                if observed is not None:assert abs(float(f[col])-observed)<1e-7
                event_checks+=1
            if f['actual_off_s']:
                assert abs(float(f['departure_delay_s'])-(float(f['actual_off_s'])-float(f['requested_s'])))<1e-7
            if f['completed_s']:
                assert f['status']=='completed'
                assert float(f['actual_off_s'])<=float(f['takeoff_s'])<=float(f['touchdown_s'])<=float(f['completed_s'])
                assert abs(float(f['actual_block_s'])-(float(f['completed_s'])-float(f['actual_off_s'])))<1e-7
        assert sum(f['status']=='completed' for f in part)==int(case['completed'])
        assert sum(bool(f['touchdown_s']) for f in part)==int(case['touchdowns'])
        near=read(run/'pair_screen.csv') if (run/'pair_screen.csv').exists() else []
        assert len(near)==int(case['screen_pair_seconds'])
        assert all(float(x['horizontal_m'])<120 and float(x['vertical_m'])<45 for x in near)
        corrected=dict(raw)
        for k in ('departure_delay_mean_s','departure_delay_p95_s'):
            corrected['initial_assignment_'+k]=corrected[k]
            corrected[k]=float(case[k]) if case[k] else None
        corrected['metrics_note']='Departure delays here are recomputed from off_block events. Raw run result.json preserves the original assignment-based draft metric; use tables/native_cases.csv and native_flights.csv for report metrics.'
        normalized.append(corrected)
    manifest=json.loads((OUT/'inputs/manifest.json').read_text(encoding='utf-8'))
    changed=[e['path'] for kind in ('code','native') for e in manifest[kind] if digest(ROOT/e['path'])!=e['sha256']]
    assert not changed,changed
    for e in manifest['sources']:
        assert digest(OUT/'inputs'/e['file'])==e['sha256']
    reservations=read(OUT/'reservation/runs.csv');groups=read(OUT/'reservation/groups.csv')
    assert len(reservations)==len({r['configuration_key'] for r in reservations})==1480
    mapping={r['configuration_key']:r for r in reservations};buckets={}
    for g in groups:
        r=mapping[g['configuration_key']]
        key=(g['group'],g['label'],float(r['demand_mov_h']))
        buckets.setdefault(key,[]).append(int(r['seed']))
    assert all(sorted(v)==list(range(2001,2021)) for v in buckets.values())
    statuses=json.loads((OUT/'function_checks.json').read_text(encoding='utf-8'))
    counts=Counter(c['status'] for s in statuses['suites'] for c in s['cases'])
    assert counts=={'passed':91,'failed':1}
    s=json.loads((OUT/'analysis_summary.json').read_text(encoding='utf-8'))
    assert s['native_completed']==sum(int(r['completed']) for r in cases)
    assert s['native_touchdowns']==sum(int(r['touchdowns']) for r in cases)
    assert s['screen_pair_seconds']==sum(int(r['screen_pair_seconds']) for r in cases)
    for name,number in [('route_nodes.csv',246),('route_links.csv',486),('vertiport_inventory.csv',28)]:assert len(read(OUT/'tables'/name))==number
    (OUT/'normalized_native_results.json').write_text(json.dumps(normalized,ensure_ascii=False,indent=2),encoding='utf-8')
    qa={'status':'passed','native_cases':90,'planned_flights':720,'raw_event_field_checks':event_checks,
        'new_reservation_configurations':1480,'all_groups_have_20_distinct_seeds':True,
        'production_code_and_native_hashes_unchanged':True,'checks':dict(counts),
        'important_distinction':'Data integrity passed. Operational suitability is conditional; one native regression remains failed.'}
    (OUT/'qa').mkdir(exist_ok=True)
    (OUT/'qa/data_validation.json').write_text(json.dumps(qa,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(qa,ensure_ascii=False,indent=2))
if __name__=='__main__':main()
