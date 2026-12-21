"""Produce traceable tables from reservation results and native event logs."""
from collections import Counter, defaultdict
from pathlib import Path
import csv
import hashlib
import json
import math
import statistics as st
import sys

ROOT=Path(__file__).resolve().parents[3]
OUT=ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'

def read_csv(p):
    with p.open(encoding='utf-8-sig',newline='') as f: return list(csv.DictReader(f))

def write_csv(p, rows):
    if not rows:return
    fields=list(dict.fromkeys(k for r in rows for k in r))
    with p.open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.DictWriter(f,fieldnames=fields);w.writeheader();w.writerows(rows)

def quantile(v,q=.95):
    v=sorted(v)
    if not v:return None
    x=(len(v)-1)*q;i=int(x)
    return v[i]+(v[min(i+1,len(v)-1)]-v[i])*(x-i)

def describe(v):
    v=[float(x) for x in v if x is not None and str(x)!='']
    if not v:return {'n':0,'mean':None,'min':None,'max':None,'ci95':None}
    ci=2.093024054*st.stdev(v)/math.sqrt(len(v)) if len(v)==20 else None
    return {'n':len(v),'mean':st.mean(v),'min':min(v),'max':max(v),'ci95':ci}

def reservation():
    rows=read_csv(OUT/'reservation/runs.csv'); groups=read_csv(OUT/'reservation/groups.csv')
    lookup={r['configuration_key']:r for r in rows}; grouped=defaultdict(list)
    for g in groups:
        r=lookup[g['configuration_key']]
        grouped[(g['group'],g['label'],float(r['demand_mov_h']))].append(r)
    summary=[]
    for (group,label,demand),part in sorted(grouped.items()):
        out={'group':group,'label':label,'demand_mov_h':demand,'n':len(part)}
        for column in ('throughput_mov_h','p95_arrival_delay_s','p95_departure_delay_s','origin_backlog_growth_per_h','late_fraction'):
            d=describe(r[column] for r in part)
            out[column]=d['mean'];out[column+'_ci95']=d['ci95']
        out['service_screen_pass']=(out['p95_arrival_delay_s']+out['p95_arrival_delay_s_ci95']<=300 and out['origin_backlog_growth_per_h']<=1)
        summary.append(out)
    write_csv(OUT/'tables/reservation_summary.csv',summary)
    paired=[]
    for condition in ('balanced','direction80','turn_cv06'):
        for demand in (60.,90.,120.):
            base={r['seed']:r for r in grouped[('intervention','base_'+condition,demand)]}
            for name in ('stands16','turn6min','ideal_shared'):
                other={r['seed']:r for r in grouped[('intervention',name+'_'+condition,demand)]}
                out={'condition':condition,'demand_mov_h':demand,'intervention':name,'n':20}
                for column in ('throughput_mov_h','p95_arrival_delay_s','origin_backlog_growth_per_h'):
                    d=describe(float(other[k][column])-float(base[k][column]) for k in base)
                    out['delta_'+column]=d['mean'];out['delta_'+column+'_ci95']=d['ci95']
                paired.append(out)
    write_csv(OUT/'tables/reservation_paired_effects.csv',paired)
    return summary,paired

def native():
    rows=[]; flights=[]; orders=[]; reasons=Counter(); cross=Counter(); exposure=Counter()
    for path in sorted((OUT/'native').glob('*.json')):
        d=json.loads(path.read_text(encoding='utf-8')); run=ROOT/'data/workspace/logs/runs'/d['run_id']
        key={k:d[k] for k in ('case','region','interval_s','condition','seed','run_id')}
        fm={r['flight_id']:dict(key,**r) for r in read_csv(run/'flights.csv')}
        timeline=defaultdict(dict); all_events=[]; last_states=[]; screen_phases=Counter()
        with (run/'events.jsonl').open(encoding='utf-8') as stream:
            for line in stream:
                e=json.loads(line)
                if e['event']=='observation':last_states=e['data']['states']
                if e['event']!='mission_event':continue
                e=e['data'];all_events.append(e);kind=e['kind'];fid=e.get('flight_id')
                if fid and kind in ('off_block','takeoff','arrival_request','final_arrival_authorized','touchdown','arrival_gate_assigned','in_block'):
                    timeline[fid].setdefault(kind,e)
                if kind=='psu_decision' and e.get('outcome') in ('hold','wait','denied','blocked'):
                    reasons[(d['region'],e.get('reason','미분류'))]+=1
        gate_order_bad=0;closed_touchdowns=0
        for fid,m in fm.items():
            events=timeline.get(fid,{})
            for label,kind in (('actual_off_s','off_block'),('takeoff_s','takeoff'),('touchdown_s','touchdown'),('completed_s','in_block')):
                m[label]=events[kind]['time_s'] if kind in events else None
            m['departure_delay_s']=max(0,m['actual_off_s']-float(m['requested_s'])) if m['actual_off_s'] is not None else None
            m['airborne_elapsed_s']=m['touchdown_s']-m['takeoff_s'] if m['touchdown_s'] is not None and m['takeoff_s'] is not None else None
            m['actual_block_s']=m['completed_s']-m['actual_off_s'] if m['completed_s'] is not None and m['actual_off_s'] is not None else None
            m['request_to_completion_s']=m['completed_s']-float(m['requested_s']) if m['completed_s'] is not None else None
            m['touchdown_to_gate_s']=m['completed_s']-m['touchdown_s'] if m['completed_s'] is not None and m['touchdown_s'] is not None else None
            m['status']='completed' if m['completed_s'] is not None else m['status']
            m['final_phase']=next((s['phase'] for s in last_states if s['aircraft_id']==m['aircraft_id']),None)
            gate=events.get('arrival_gate_assigned');touch=events.get('touchdown');auth=events.get('final_arrival_authorized')
            if gate and (not touch or gate['time_s']<touch['time_s']-1e-6):gate_order_bad+=1
            if touch and d['closure_time_s'] is not None and d['closure_time_s']<=touch['time_s']<d['closure_time_s']+600:
                if touch.get('destination') in ('VP001','VP002','VP021','VP024'):
                    target='VP002' if d['region']=='seoul' else 'VP021'
                    if touch.get('destination')==target and (d['condition'].endswith('all_closure') or touch.get('arrival_fato')=='F2'):
                        closed_touchdowns+=1
            orders.append(dict(key,flight_id=fid,arrival_request_s=events.get('arrival_request',{}).get('time_s'),
                authorization_s=auth.get('time_s') if auth else None,touchdown_s=touch.get('time_s') if touch else None,
                gate_assignment_s=gate.get('time_s') if gate else None,
                gate_after_touchdown=(gate['time_s']>=touch['time_s']-1e-6) if gate and touch else None))
            flights.append(m)
        if (run/'pair_screen.csv').exists():
            for s in read_csv(run/'pair_screen.csv'):
                phase='/'.join(sorted((s['phase_a'],s['phase_b'])))
                screen_phases[phase]+=1;cross[(d['region'],d['condition'],phase)]+=1
        delays=[m['departure_delay_s'] for m in fm.values() if m['departure_delay_s'] is not None]
        holds=[float(m['observed_hold_s']) for m in fm.values()]
        target='VP002' if d['region']=='seoul' else 'VP021'
        arrivals=[e for e in all_events if e['kind']=='arrival_request' and e.get('destination')==target]
        touches=[e for e in all_events if e['kind']=='touchdown' and e.get('destination')==target]
        close=d['closure_time_s']; reopen=close+600 if close is not None else None
        arrival_exposure=sum(close<=e['time_s']<reopen for e in arrivals) if close is not None else 0
        pending=0
        if close is not None:
            for ev in timeline.values():
                req=ev.get('arrival_request');td=ev.get('touchdown')
                if req and req.get('destination')==target and req['time_s']<=close and (td is None or td['time_s']>close):pending+=1
        recovery=[e['time_s']-reopen for e in touches if e['time_s']>=reopen] if reopen is not None else []
        row=dict(key,planned=d['planned'],completed=d['completed'],touchdowns=d['touchdowns'],
            unfinished=d['planned']-d['completed'],pilot_failures=d['summary']['pilot_failures'],
            maximum_airborne=d['maximum_airborne'],simulated_s=d['simulated_s'],wall_s=d['wall_s'],
            departure_delay_mean_s=st.mean(delays) if delays else None,departure_delay_p95_s=quantile(delays),
            departure_delay_max_s=max(delays) if delays else None,observed_hold_total_s=sum(holds),
            minimum_sampled_3d_m=d['minimum_sampled_3d_m'],screen_pair_seconds=d['screen_pair_seconds'],
            screen_episodes=d['screen_episodes'],duplicate_final_owner_samples=d['duplicate_final_owner_samples'],
            touchdown_without_authority=len(d['touchdown_without_prior_authority']),gate_order_bad=gate_order_bad,
            closed_touchdowns=closed_touchdowns,closure_time_s=d['closure_time_s'],reopened=d['reopened'],
            first_target_arrival_request_s=min((e['time_s'] for e in arrivals),default=None),
            arrival_requests_during_closure=arrival_exposure,
            pending_arrivals_at_closure=pending,
            first_target_touchdown_after_reopen_s=min(recovery,default=None),
            direct_flights=d['summary']['direct_flights'],psu_hold_seconds=d['summary']['psu']['hold_seconds_total'])
        rows.append(row)
    write_csv(OUT/'tables/native_cases.csv',rows);write_csv(OUT/'tables/native_flights.csv',flights)
    write_csv(OUT/'tables/procedure_event_order.csv',orders)
    write_csv(OUT/'tables/decision_reasons.csv',[{'region':r,'reason':s,'event_count':n} for (r,s),n in reasons.most_common()])
    write_csv(OUT/'tables/screen_phases.csv',[{'region':r,'condition':c,'phase_pair':p,'pair_seconds':n} for (r,c,p),n in cross.most_common()])
    grouped=defaultdict(list)
    for r in rows:grouped[(r['region'],r['interval_s'],r['condition'])].append(r)
    summary=[]
    for (region,interval,condition),part in sorted(grouped.items()):
        item={'region':region,'interval_s':interval,'condition':condition,'runs':len(part)}
        for k in ('completed','touchdowns','departure_delay_mean_s','departure_delay_p95_s','observed_hold_total_s','minimum_sampled_3d_m','screen_pair_seconds','simulated_s'):
            desc=describe(r[k] for r in part)
            for stat in ('mean','min','max'):item[k+'_'+stat]=desc[stat]
        summary.append(item)
    write_csv(OUT/'tables/native_summary.csv',summary)
    return rows,flights,summary

def inventory():
    frozen=json.loads((OUT/'inputs/frozen.json').read_text(encoding='utf-8'))
    rows=[]
    for p in frozen['ports']:
        rows.append({k:p.get(k) for k in ('id','name','group','latitude','longitude','heading_deg','gates')}|
            {'fatos':len(p['fatos']),'takeoff':sum(x['role'] in ('takeoff','both') for x in p['fatos']),
             'landing':sum(x['role'] in ('landing','both') for x in p['fatos'])})
    write_csv(OUT/'tables/vertiport_inventory.csv',rows)
    write_csv(OUT/'tables/route_nodes.csv',frozen['network']['nodes'])
    write_csv(OUT/'tables/route_links.csv',frozen['network']['links'])
    plan=read_csv(OUT/'inputs/saved_ulsan_schedule.csv')
    hours=Counter(int(r['off_block_time'].split(':')[0]) for r in plan)
    write_csv(OUT/'tables/planned_hourly_demand.csv',[{'hour':h,'planned_departures':n} for h,n in sorted(hours.items())])
    pairs=Counter((r['origin_vertiport_id'],r['destination_vertiport_id']) for r in plan)
    write_csv(OUT/'tables/planned_od.csv',[{'origin':a,'destination':b,'flights':n} for (a,b),n in pairs.items()])
    return {'ports':len(rows),'nodes':len(frozen['network']['nodes']),'links':len(frozen['network']['links']),
        'regions':dict(Counter(r['group'] for r in rows)),'planned_flights':len(plan),'planned_aircraft':len({r['aircraft_id'] for r in plan}),
        'seat_classes':dict(Counter(r['seat_capacity'] for r in plan))}

def main():
    (OUT/'tables').mkdir(exist_ok=True)
    reservation_summary,paired=reservation(); cases,flights,summary=native();inv=inventory()
    checks=json.loads((OUT/'function_checks.json').read_text(encoding='utf-8')) if (OUT/'function_checks.json').exists() else {}
    summary={'inventory':inv,'reservation_unique_new':len(read_csv(OUT/'reservation/runs.csv')),
        'reservation_prior':4640,'native_cases':len(cases),'native_planned':sum(r['planned'] for r in cases),
        'native_completed':sum(r['completed'] for r in cases),'native_touchdowns':sum(r['touchdowns'] for r in cases),
        'pilot_failures':sum(r['pilot_failures'] for r in cases),'screen_pair_seconds':sum(r['screen_pair_seconds'] for r in cases),
        'screen_episodes':sum(r['screen_episodes'] for r in cases),'cases_with_screen':sum(r['screen_pair_seconds']>0 for r in cases),
        'duplicate_final_owner_samples':sum(r['duplicate_final_owner_samples'] for r in cases),
        'touchdown_without_authority':sum(r['touchdown_without_authority'] for r in cases),
        'closed_touchdowns':sum(r['closed_touchdowns'] for r in cases),'gate_order_bad':sum(r['gate_order_bad'] for r in cases),
        'function_statuses':dict(Counter(c['status'] for s in checks.get('suites',[]) for c in s['cases']))}
    (OUT/'analysis_summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(summary,ensure_ascii=False,indent=2))

if __name__=='__main__':main()
