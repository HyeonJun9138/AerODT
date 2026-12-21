"""Independently reconcile all saved Seoul events, flights and trajectory frames."""
from pathlib import Path
from collections import Counter, defaultdict
import csv, hashlib, json, math
import numpy as np

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'data/workspace/documents/20261009_seoul_run_report'
I=OUT/'inputs'; T=OUT/'tables'
AIR={'climb','cruise','descent','hold','landing'}
MILESTONES=('off_block','takeoff','arrival_request','final_arrival_authorized','touchdown','arrival_gate_assigned','in_block')

def load(name): return json.loads((I/name).read_text(encoding='utf-8'))
def save(name,value):
    (OUT/name).parent.mkdir(parents=True,exist_ok=True)
    (OUT/name).write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')
def csvout(name,rows):
    rows=list(rows)
    if not rows:return
    with (T/name).open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.DictWriter(f,fieldnames=list(dict.fromkeys(k for r in rows for k in r)))
        w.writeheader();w.writerows({k:json.dumps(v,ensure_ascii=False) if isinstance(v,(list,dict)) else v for k,v in r.items()} for r in rows)
def stats(v):
    a=[x for x in v if x is not None]
    return {'n':len(a),'mean':float(np.mean(a)) if a else None,'p50':float(np.percentile(a,50)) if a else None,'p95':float(np.percentile(a,95)) if a else None,'max':max(a) if a else None}
def clock(s):
    s=round(s);return f'{s//3600:02}:{s//60%60:02}:{s%60:02}'
def seconds(s): return sum(float(v)*m for v,m in zip(s.split(':'),(3600,60,1))) if s else None

def main():
    raw=load('recording/summary.json'); prox=load('proximity/proximity.json')
    assert raw['scenario_id']==prox['scenario_id']=='f7b650d57a75de67-525e41'
    start=raw['result']['opens_s'];end=raw['result']['time_s'];close=raw['result']['closes_s']
    with (I/'recording/flights.csv').open(encoding='utf-8-sig',newline='') as f: original=list(csv.DictReader(f))
    plans={r['flight_plan_id']:r for r in original};assert len(plans)==len(original)==1964
    counts=Counter();first=defaultdict(dict);last=defaultdict(dict);byflight=defaultdict(Counter)
    event_first={};event_last={};times=defaultdict(list);milestones=[];decision_counts=Counter();warnings=defaultdict(set)
    latest_energy={};energy_policy=Counter();last_aircraft=defaultdict(dict);reason_counts=Counter();sequence=0
    useful=[]
    for line in (I/'recording/events.jsonl').open(encoding='utf-8'):
        e=json.loads(line);sequence+=1;assert e['event_sequence']==sequence
        k=e['kind'];f=e.get('flight_id');counts[k]+=1;times[k].append(e['time_s'])
        event_first.setdefault(k,e);event_last[k]=e
        if f:
            assert f in plans
            first[f].setdefault(k,e);last[f][k]=e;byflight[f][k]+=1
            assert (e['aircraft_id'],e['origin'],e['destination'])==(plans[f]['aircraft_id'],plans[f]['origin'],plans[f]['destination'])
        if k in MILESTONES:milestones.append(e)
        if k=='psu_decision':decision_counts[(e.get('node'),e.get('outcome'),e.get('reason'))]+=1
        if k=='approach_suspended':reason_counts[e.get('reason','')]+=1
        if k in ('battery_low','battery_critical','battery_depleted'):warnings[k].add(f)
        if 'energy' in e:latest_energy[f]=e;energy_policy[e['energy']['policy']]+=1
        if e.get('aircraft_id'):last_aircraft[e['aircraft_id']][k]=e
        if k in MILESTONES or k in ('battery_low','battery_critical','battery_depleted'):useful.append(e)
    assert sequence==raw['events']
    flights=[];checks=0;order_bad=[];csv_mismatch=[]
    for f,p0 in plans.items():
        ev=first[f]; off=ev.get('off_block');touch=ev.get('touchdown');block=ev.get('in_block')
        r={'flight_id':f,'aircraft_id':p0['aircraft_id'],'origin':p0['origin'],'destination':p0['destination'],'seats':int(p0['seats']),
           'planned_departure_s':seconds(p0['planned_off_block']),'planned_arrival_s':seconds(p0['planned_touchdown']),
           'actual_departure_s':off['time_s'] if off else None,'actual_arrival_s':touch['time_s'] if touch else None,
           'actual_in_block_s':block['time_s'] if block else None,
           'off_delay_s':off['delay_s'] if off else None,'touch_delay_s':float(p0['touchdown_delay_s']) if p0['touchdown_delay_s'] else None,
           'in_block_delay_s':block.get('late_s') if block and p0['planned_touchdown'] else None,
           'outcome':'GATE 완료' if block else '접지 후 대기' if touch else '공중 미완료' if off else '미출발',
           'hold_s':prox.get('flight_waits',{}).get(f,{}).get('reported_hold_seconds',0),
           'touchdown_hold_s':touch.get('hold_s') if touch else None,
           'departure_fato':(off or ev.get('psu_decision',{})).get('departure_fato'),
           'arrival_fato':(touch or off or ev.get('psu_decision',{})).get('arrival_fato'),
           'approach_suspended_events':byflight[f]['approach_suspended'],
           'actual_block_s':block['time_s']-off['time_s'] if block else None,
           'post_touchdown_s':(block['time_s'] if block else end)-touch['time_s'] if touch else None,
           'observed_elapsed_s':end-off['time_s'] if off else None,
           'completed_by_planned_close':bool(block and block['time_s']<=close),
           'depleted_warning':f in warnings['battery_depleted']}
        for k in ('takeoff','arrival_request','final_arrival_authorized','arrival_gate_assigned'):
            r[k+'_s']=ev.get(k,{}).get('time_s')
        for k in ('energy_used_kwh','energy_deficit_kwh','charge_grid_kwh','battery_min_pct'):
            r[k]=float(p0[k]) if p0[k] else None
        for key,kind in [('actual_off_block','off_block'),('actual_touchdown','touchdown')]:
            a=seconds(p0[key]);b=ev.get(kind,{}).get('time_s');checks+=1
            if (a is None)!=(b is None) or a is not None and abs(a-b)>.51:csv_mismatch.append([f,key,a,b])
        if off:
            assert float(p0['off_block_delay_s'])==off['delay_s'];checks+=1
        if touch:
            assert abs(float(p0['hold_seconds'])-touch['hold_s'])<.11;checks+=1
            if not r['final_arrival_authorized_s'] or r['final_arrival_authorized_s']>touch['time_s']:order_bad.append([f,'touch_without_prior_authority'])
        if r['arrival_gate_assigned_s'] is not None and (not touch or r['arrival_gate_assigned_s']<touch['time_s']):order_bad.append([f,'gate_assigned_before_touchdown'])
        if block and (not touch or block['time_s']<touch['time_s']):order_bad.append([f,'in_block_before_touchdown'])
        for k in MILESTONES:
            if byflight[f][k]>1:order_bad.append([f,'duplicate_'+k])
        flights.append(r)
    assert not csv_mismatch,csv_mismatch[:5]
    assert counts['off_block']==1786 and counts['touchdown']==1773 and counts['in_block']==1768
    csvout('flights.csv',flights);csvout('mission_events.csv',milestones)
    csvout('event_counts.csv',[{'kind':k,'count':n,'first_s':times[k][0],'last_s':times[k][-1]} for k,n in counts.most_common()])
    csvout('psu_decisions.csv',[{'node':a,'outcome':b,'reason':c,'count':n} for (a,b,c),n in decision_counts.most_common()])
    minimum=min(prox['pairs'],key=lambda a:a['minimum_3d']['distance_m'])
    csvout('source_pair_minima.csv',[{'aircraft_a':x['aircraft_ids'][0],'aircraft_b':x['aircraft_ids'][1],'samples':x['samples'],**x['minimum_3d']} for x in prox['pairs']])
    snap=load('design/snapshot.json');current={p['id']:p for p in load('current_vertiports.json')['vertiports']}
    ports=snap['ports'][:18];ids=[p['id'] for p in ports]
    changed=[p['id'] for p in ports if any(p.get(k)!=current[p['id']].get(k) for k in ('latitude','longitude','gates','fatos','pattern','heading_deg','platform_height_m','takeoff_height_m','landing_height_m','vehicle_d_m'))]
    assert not changed
    network=next(s for s in snap['sections'] if {p['id'] for p in s['ports']}==set(ids))
    save('environment.json',{'ports':ports,'network':network,'policy':prox['policy'],'design_created_at':snap['created_at'],
        'design_note':'2026-10-07 design snapshot, identical to current facility definitions. Original run did not retain complete environment snapshot.',
        'geometry_changed_vs_current':changed})
    csvout('vertiport_coordinates.csv',[{k:p[k] for k in ('id','name','latitude','longitude','heading_deg','platform_height_m','pattern','gates','fatos','updated_at')} for p in ports])
    for name in ('nodes','fatos','links'):csvout('design_'+name+'.csv',network[name])
    parked=[]
    for aircraft,events in last_aircraft.items():
        b=events.get('in_block');o=events.get('off_block')
        if b and (not o or b['time_s']>o['time_s']):parked.append({'aircraft_id':aircraft,'vertiport':b['destination'],'gate':b['stand'],'in_block_s':b['time_s'],'flight_id':b['flight_id']})
    assert len(parked)==raw['result']['parked']==89
    assert len({(r['vertiport'],r['gate']) for r in parked})==len(parked)
    csvout('final_gate_occupancy.csv',parked)
    incomplete=[r for r in flights if r['actual_departure_s'] is not None and r['actual_in_block_s'] is None]
    critical={r['flight_id'] for r in incomplete}|set(minimum['minimum_3d']['flight_ids'])
    save('critical_event_timelines.json',{f:[e for e in useful if e['flight_id']==f]+[last[f][k] for k in ('psu_decision','pilot_guidance','ground_decision','approach_suspended','hold','hold_released') if k in last[f]] for f in critical})
    for r in incomplete:
        f=r['flight_id'];r['following_unstarted']=sum(x['aircraft_id']==r['aircraft_id'] and x['actual_departure_s'] is None for x in flights)
        for k in ('psu_decision','ground_decision','pilot_guidance','approach_suspended'):
            e=last[f].get(k,{});r['last_'+k+'_s']=e.get('time_s');r['last_'+k+'_reason']=e.get('reason') or e.get('instruction') or ''
    for r in flights:
        if r['actual_departure_s'] is None:
            e=last[r['flight_id']].get('psu_decision',{});r['last_psu_reason']=e.get('reason','기록된 PSU 결정 없음');r['last_psu_node']=e.get('node','')
    csvout('unstarted_flights.csv',[r for r in flights if r['actual_departure_s'] is None])
    port_rows=[]
    for p in ports:
        incoming=[r for r in flights if r['destination']==p['id']];outgoing=[r for r in flights if r['origin']==p['id']]
        occupied=[r['gate'] for r in parked if r['vertiport']==p['id']]
        assert all(int(x[1:])<=p['gates'] for x in occupied)
        port_rows.append({'id':p['id'],'name':p['name'],'gates':p['gates'],'fatos':len(p['fatos']),
            'planned_departures':len(outgoing),'departed':sum(r['actual_departure_s'] is not None for r in outgoing),
            'not_departed':sum(r['actual_departure_s'] is None for r in outgoing),'planned_arrivals':len(incoming),
            'touchdowns':sum(r['actual_arrival_s'] is not None for r in incoming),'gate_completed':sum(r['actual_in_block_s'] is not None for r in incoming),
            'completed_by_close':sum(r['completed_by_planned_close'] for r in incoming),'arrival_p95_s':stats(max(0,r['touch_delay_s']) for r in incoming if r['touch_delay_s'] is not None)['p95'],
            'hold_total_s':sum(r['hold_s'] for r in incoming),'standing':len(occupied),'occupied_gates':occupied,
            'airborne_unfinished':sum(r['outcome']=='공중 미완료' for r in incoming),'ground_unfinished':sum(r['outcome']=='접지 후 대기' for r in incoming)})
    csvout('facilities.csv',port_rows)
    od=[]
    for a in ids:
        for b in ids:
            rr=[r for r in flights if r['origin']==a and r['destination']==b]
            if rr:od.append({'origin':a,'destination':b,'planned':len(rr),'departed':sum(r['actual_departure_s'] is not None for r in rr),'gate_completed':sum(r['actual_in_block_s'] is not None for r in rr),'unfinished':sum(r['actual_in_block_s'] is None for r in rr)})
    csvout('od.csv',od)
    aircraft=[]
    for a in sorted({r['aircraft_id'] for r in flights}):
        rr=[r for r in flights if r['aircraft_id']==a]
        aircraft.append({'aircraft':a,'seats':rr[0]['seats'],'planned':len(rr),'gate_completed':sum(r['actual_in_block_s'] is not None for r in rr),'unstarted':sum(r['actual_departure_s'] is None for r in rr),'hold_s':sum(r['hold_s'] for r in rr)})
    csvout('aircraft.csv',aircraft)
    checkpoints=[]
    for label,moment in [('계획 종료',close),('24시',86400),('30시',108000),('관측 종료',end)]:
        checkpoints.append({'label':label,'time_s':moment,'departed':sum(r['actual_departure_s'] is not None and r['actual_departure_s']<=moment for r in flights),'touchdowns':sum(r['actual_arrival_s'] is not None and r['actual_arrival_s']<=moment for r in flights),'gate_completed':sum(r['actual_in_block_s'] is not None and r['actual_in_block_s']<=moment for r in flights)})
    csvout('checkpoints.csv',checkpoints)
    hourly=[]
    for hour in range(int(start//3600),int(end//3600)+1):
        a,b=hour*3600,(hour+1)*3600;row={'hour':hour,'observed_seconds':max(0,min(end,b)-max(start,a))}
        for label,key in [('planned','planned_departure_s'),('off_block','actual_departure_s'),('touchdown','actual_arrival_s'),('in_block','actual_in_block_s')]:row[label]=sum(r[key] is not None and a<=r[key]<b for r in flights)
        hourly.append(row)
    csvout('hourly_movements.csv',hourly)
    summary={'scenario_id':raw['scenario_id'],'saved_at_epoch':raw['recorded_at'],'virtual_date':None,'start_s':start,'planned_close_s':close,'end_s':end,'elapsed_s':end-start,
        'planned':len(flights),'aircraft':len(aircraft),'departed':counts['off_block'],'touchdowns':counts['touchdown'],'gate_completed':counts['in_block'],
        'not_departed':178,'active_airborne':13,'active_ground':5,'pilot_failures':counts['pilot_failed'],'checkpoints':checkpoints,
        'planned_passengers':raw['schedule']['passengers'],'passenger_counts_per_flight_available':False,
        'missing_planned_touchdown':[r['flight_id'] for r in flights if r['planned_arrival_s'] is None],
        'last_in_block_s':max(times['in_block']),'last_takeoff_s':max(times['takeoff']),'last_touchdown_s':max(times['touchdown']),
        'no_completion_elapsed_s':end-max(times['in_block']),'departure_delay_s':stats(max(0,r['off_delay_s']) for r in flights if r['off_delay_s'] is not None),
        'arrival_delay_s':stats(max(0,r['touch_delay_s']) for r in flights if r['touch_delay_s'] is not None),
        'gate_delay_s':stats(max(0,r['in_block_delay_s']) for r in flights if r['in_block_delay_s'] is not None),
        'actual_block_s':stats(r['actual_block_s'] for r in flights),'completed_hold_s':stats(r['hold_s'] for r in flights if r['actual_in_block_s'] is not None),
        'all_started_hold_s':stats(r['hold_s'] for r in flights if r['actual_departure_s'] is not None),
        'touchdown_on_time_5min':sum(r['touch_delay_s'] is not None and r['touch_delay_s']<=300 for r in flights),
        'battery_warning_flights':{k:len(v) for k,v in warnings.items()},'energy_policy':dict(energy_policy),
        'energy_deficit_flights':sum((r['energy_deficit_kwh'] or 0)>0 for r in flights),
        'event_counts':dict(counts),'procedure_order_violations':order_bad,'source_minimum_pair':minimum,
        'source_proximity':{k:v for k,v in prox.items() if k not in ('pairs','flight_waits','policy')},
        'incomplete_following_plans':sum(r['following_unstarted'] for r in incomplete),
        'unstarted_aircraft':len({r['aircraft_id'] for r in flights if r['actual_departure_s'] is None}),
        'unstarted_last_reasons':dict(Counter(r['last_psu_reason'] for r in flights if r['actual_departure_s'] is None)),
        'aircraft_seat_classes':dict(Counter(a['seats'] for a in aircraft)),
        'approach_suspension_reasons':dict(reason_counts),'psu_hold_statistics':load('recording/holds.json')['statistics']}
    print('EVENT_ANALYSIS',len(flights),sequence,Counter(r['outcome'] for r in flights),flush=True)
    pair_min={};phase_counts=Counter();pair_count=0;frames=0;rows_count=0;first_time=None;last_time=None;max_gap=0
    timeline=[];frame=[];frame_time=None;routes=defaultdict(list);last_route={};replay=[];last_replay=-math.inf
    critical_trace=[];minimum_trace=[];next_timeline=start;exact_peaks={'air_phase_count':0,'active_recorded':0,'hold_phase_count':0}
    min_t=minimum['minimum_3d']['time_s'];min_aircraft=set(minimum['aircraft_ids']);rounded_min=None
    final_byflight={};phase_rows=Counter();hour_screen=Counter();track_flights=Counter();duplicate_frames=0
    def consume(t,frame):
        nonlocal frames,first_time,last_time,max_gap,pair_count,last_replay,next_timeline,rounded_min,duplicate_frames
        if first_time is None:first_time=t
        if last_time is not None:max_gap=max(max_gap,t-last_time)
        last_time=t;frames+=1
        if len({r['aircraft_id'] for r in frame})!=len(frame):duplicate_frames+=1
        air=[r for r in frame if r['phase'] in AIR]
        phases=Counter(r['phase'] for r in frame)
        for k,v in [('air_phase_count',len(air)),('active_recorded',len(frame)),('hold_phase_count',phases['hold'])]:
            if v>exact_peaks[k]:exact_peaks[k]=v;exact_peaks[k+'_time_s']=t
        if len(air)>1:
            c=np.array([[math.radians(r['lat']),math.radians(r['lon']),r['alt']] for r in air])
            ii,jj=np.triu_indices(len(air),1);a,b=c[ii],c[jj]
            hav=np.sin((a[:,0]-b[:,0])/2)**2+np.cos(a[:,0])*np.cos(b[:,0])*np.sin((a[:,1]-b[:,1])/2)**2
            h=2*6371008.8*np.arcsin(np.sqrt(np.clip(hav,0,1)));v=np.abs(a[:,2]-b[:,2]);d=np.hypot(h,v)
            k=int(np.argmin(d));ra,rb=air[ii[k]],air[jj[k]]
            if rounded_min is None or float(d[k])<rounded_min['distance_3d_m']:
                rounded_min={'time_s':t,'distance_3d_m':float(d[k]),'horizontal_m':float(h[k]),'vertical_m':float(v[k]),'aircraft':[ra['aircraft_id'],rb['aircraft_id']],'flights':[ra['flight_id'],rb['flight_id']],'phases':[ra['phase'],rb['phase']]}
            hits=np.where((h<120)&(v<45))[0];pair_count+=len(hits);hour_screen[int(t//3600)]+=len(hits)
            for k in hits:
                ra,rb=air[ii[k]],air[jj[k]];key=tuple(sorted((ra['aircraft_id'],rb['aircraft_id'])))
                z=pair_min.setdefault(key,{'aircraft_a':key[0],'aircraft_b':key[1],'screen_samples':0,'first_s':t,'last_s':t,'minimum_3d_m':math.inf})
                z['screen_samples']+=1;z['last_s']=t
                if d[k]<z['minimum_3d_m']:z.update(minimum_3d_m=float(d[k]),time_min_s=t,flight_a=ra['flight_id'],flight_b=rb['flight_id'],phase_a=ra['phase'],phase_b=rb['phase'])
                phase_counts[' / '.join(sorted((ra['phase'],rb['phase'])))]+=1
            if abs(t-min_t)<=40:
                matches=[k for k in range(len(ii)) if {air[ii[k]]['aircraft_id'],air[jj[k]]['aircraft_id']}==min_aircraft]
                if matches:
                    k=matches[0];minimum_trace.append({'time_s':t,'relative_s':t-min_t,'horizontal_m':float(h[k]),'vertical_m':float(v[k]),'distance_3d_m':float(d[k])})
        if t>=next_timeline:
            timeline.append({'time_s':t,'active_recorded':len(frame),'air_phase_count':len(air),'hold_phase_count':phases['hold'],'gate_in_count':phases['gate_in']});next_timeline=t+30
        if t-last_replay>=120 or abs(t-min_t)<3:
            replay.append({'time_s':t,'states':frame});last_replay=t
        for r in frame:
            f=r['flight_id'];final_byflight[f]=r;track_flights[f]+=1;phase_rows[r['phase']]+=1
            if t-last_route.get(f,-math.inf)>=20:
                routes[f].append([t,r['lat'],r['lon'],r['alt'],r['phase']]);last_route[f]=t
            if f in critical and (abs(t-min_t)<60 or t-last_route.get('critical:'+f,-math.inf)>=30):
                critical_trace.append(r);last_route['critical:'+f]=t
    for line in (I/'recording/tracks.jsonl').open(encoding='utf-8'):
        r=json.loads(line);t=r['t'];rows_count+=1
        if frame_time is not None:
            assert t>=frame_time
            if t!=frame_time:consume(frame_time,frame);frame=[]
        frame_time=t;frame.append(r)
        if rows_count%500000==0:print('TRACKS',rows_count,clock(t),flush=True)
    if frame:consume(frame_time,frame)
    assert rows_count==raw['track_rows'] and not duplicate_frames
    for r in incomplete:
        a=final_byflight[r['flight_id']];r.update({'phase':a['phase'],'last_track_s':a['t'],'latitude':a['lat'],'longitude':a['lon'],'altitude_m':a['alt'],'speed_mps':a['spd'],'battery_pct':a.get('battery_pct')})
        assert abs(a['t']-end)<.1
    csvout('unfinished_flights.csv',incomplete);csvout('sample_timeline.csv',timeline)
    csvout('rounded_track_pair_screen.csv',sorted(pair_min.values(),key=lambda x:x['minimum_3d_m']))
    csvout('screen_phase_counts.csv',[{'phase_pair':k,'samples':v} for k,v in phase_counts.most_common()])
    csvout('screen_hourly.csv',[{'hour':k,'samples':v} for k,v in sorted(hour_screen.items())])
    csvout('minimum_pair_trace.csv',minimum_trace);csvout('critical_tracks.csv',critical_trace)
    csvout('final_aircraft_positions.csv',[final_byflight[r['flight_id']] for r in incomplete])
    save('routes_observed.json',routes)
    summary['trajectory']={'rows':rows_count,'declared_rows':raw['track_rows'],'frames':frames,'first_s':first_time,'last_s':last_time,'max_gap_s':max_gap,
        'air_phase_definition':sorted(AIR),'pair_screen_samples':pair_count,'screen_pairs':len(pair_min),'rounded_minimum':rounded_min,
        'exact_frame_peaks':exact_peaks,'phase_row_counts':dict(phase_rows),'flights_with_tracks':len(track_flights)}
    save('summary.json',summary)
    replay.append({'time_s':last_time,'states':frame})
    save('replay_data.json',{'scenario_id':raw['scenario_id'],'summary':summary,'ports':ports,'frames':replay,'minimum':minimum})
    diagnostics=Counter();dn=0
    for line in (I/'recording/diagnostics.jsonl').open(encoding='utf-8'):
        d=json.loads(line);dn+=1;assert d['diagnostic_sequence']==dn;diagnostics[(d.get('component'),d.get('kind'))]+=1
    csvout('diagnostic_counts.csv',[{'component':a,'kind':b,'count':n} for (a,b),n in diagnostics.most_common()])
    quality={'status':'passed','plans':len(flights),'raw_events':sequence,'event_sequence_contiguous':True,'csv_event_checks':checks,'csv_event_mismatches':csv_mismatch,
        'raw_tracks':rows_count,'declared_tracks_match':rows_count==raw['track_rows'],'duplicate_aircraft_in_frame':duplicate_frames,
        'procedure_event_violations':order_bad,'diagnostic_rows':dn,'reconstructed_parked':len(parked),'geometry_verified_against_design':len(ports),
        'native_precision_minimum_m':minimum['minimum_3d']['distance_m'],'rounded_minimum_m':rounded_min['distance_3d_m'],
        'notes':['Integrity checks are distinct from an operational suitability verdict.','CSV status flown means touchdown, not GATE completion.',
        'No per-flight passenger count or full run-time environment snapshot retained.','Design figures are explicitly dated 2026-10-07.',
        'Phase-pair screen uses rounded stored points and both aircraft in the listed phases; original proximity includes at least one airborne.']}
    save('qa/data_validation.json',quality)
    print('DONE',json.dumps({'gate':1768,'tracks':rows_count,'peaks':exact_peaks,'minimum':rounded_min,'incomplete':len(incomplete)},ensure_ascii=False),flush=True)

if __name__=='__main__':main()
