"""Independent event and trajectory analysis of one frozen Ulsan operation."""
from pathlib import Path
from collections import Counter,defaultdict
import csv,json,math,statistics,hashlib,sys
import numpy as np

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'data/workspace/documents/20261008_ulsan_run_report'
I=OUT/'inputs';T=OUT/'tables'
AIR_PHASES={'climb','cruise','descent','hold','landing'}

def load(name):return json.loads((I/name).read_text(encoding='utf-8'))
def save(name,data):
    (OUT/name).parent.mkdir(parents=True,exist_ok=True)
    (OUT/name).write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
def csvout(name,rows):
    rows=list(rows)
    if not rows:return
    with (T/name).open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.DictWriter(f,fieldnames=list(dict.fromkeys(k for r in rows for k in r)))
        w.writeheader();w.writerows([{k:json.dumps(v,ensure_ascii=False) if isinstance(v,(list,dict)) else v for k,v in r.items()} for r in rows])
def stat(vals):
    x=[v for v in vals if v is not None]
    return {'n':len(x),'mean':float(np.mean(x)) if x else None,'p50':float(np.percentile(x,50)) if x else None,'p95':float(np.percentile(x,95)) if x else None,'max':max(x) if x else None}
def clock(t):
    s=round(t);return f'{s//3600:02}:{s//60%60:02}:{s%60:02}'

def main():
    T.mkdir(exist_ok=True)
    status=load('status_before.json');end=status['time_s'];start=status['opens_s'];close=status['closes_s']
    flights=[r for n in range(1,13) for r in load(f'sorties_{n:02}.json')['rows']]
    byid={r['flight_id']:r for r in flights};assert len(byid)==len(flights)==1141
    with (I/'saved_ulsan_schedule.csv').open(encoding='utf-8-sig',newline='') as f:plans=list(csv.DictReader(f))
    for p in plans:
        r=byid[p['flight_plan_id']]
        assert (r['aircraft_id'],r['origin'],r['destination'],r['seats'],r['passengers'])==(p['aircraft_id'],p['origin_vertiport_id'],p['destination_vertiport_id'],int(p['seat_capacity']),int(p['passenger_count']))
        seconds=sum(float(v)*m for v,m in zip(p['off_block_time'].split(':'),(3600,60,1)))
        assert seconds==r['planned_departure_s']
        r['route_nodes']=json.loads(p['route_path'])
    event_counts=Counter();first=defaultdict(dict);last_events={};event_sequence=[];byflight=defaultdict(list)
    event_times=defaultdict(list);decision_counts=Counter();energy_warnings=defaultdict(set);milestones=[]
    for line in (I/'recording/events.jsonl').open(encoding='utf-8'):
        e=json.loads(line);k=e['kind'];f=e.get('flight_id');event_counts[k]+=1;event_sequence.append(e['event_sequence'])
        event_times[k].append(e['time_s']);last_events[k]=e
        if f:
            first[f].setdefault(k,e)
            if k!='battery_sample':byflight[f].append(e)
        if k=='psu_decision':decision_counts[(e.get('node'),e.get('outcome'),e.get('reason'))]+=1
        if k in ('battery_low','battery_critical','battery_depleted'):energy_warnings[k].add(f)
        if k in ('off_block','takeoff','arrival_request','final_arrival_authorized','touchdown','arrival_gate_assigned','in_block'):
            milestones.append({k2:v for k2,v in e.items() if k2 not in ('blocked_by',)})
    assert event_sequence==list(range(1,len(event_sequence)+1))
    assert len(event_sequence)==status['recording']['events']
    field_checks=0;order_bad=[]
    for r in flights:
        ev=first[r['flight_id']]
        for api,kind in [('actual_departure_s','off_block'),('actual_arrival_s','touchdown'),('actual_in_block_s','in_block')]:
            value=ev.get(kind,{}).get('time_s')
            assert value==r[api],(r['flight_id'],api,value,r[api]);field_checks+=1
        for kind in ('takeoff','arrival_request','final_arrival_authorized','arrival_gate_assigned'):
            r[kind+'_s']=ev.get(kind,{}).get('time_s')
        r['gate_completed']=r['actual_in_block_s'] is not None
        r['touchdown_completed']=r['actual_arrival_s'] is not None
        r['outcome']='GATE 완료' if r['gate_completed'] else '접지 후 대기' if r['touchdown_completed'] else '공중 미완료' if r['actual_departure_s'] is not None else '미출발'
        r['observed_elapsed_s']=end-r['actual_departure_s'] if r['actual_departure_s'] is not None else None
        r['post_touchdown_s']=(r['actual_in_block_s'] or end)-r['actual_arrival_s'] if r['touchdown_completed'] else None
        r['airborne_elapsed_s']=(r['actual_arrival_s'] or end)-r['takeoff_s'] if r['takeoff_s'] is not None else None
        r['actual_block_s']=r['actual_in_block_s']-r['actual_departure_s'] if r['gate_completed'] else None
        r['completed_by_planned_close']=r['actual_in_block_s'] is not None and r['actual_in_block_s']<=close
        r['off_delay_s']=(r['actual_departure_s']-r['planned_departure_s']) if r['actual_departure_s'] is not None else None
        r['touch_delay_s']=(r['actual_arrival_s']-r['planned_arrival_s']) if r['actual_arrival_s'] is not None else None
        r['in_block_delay_s']=(r['actual_in_block_s']-r['planned_in_block_s']) if r['actual_in_block_s'] is not None else None
        if r['touchdown_completed'] and (r['final_arrival_authorized_s'] is None or r['final_arrival_authorized_s']>r['actual_arrival_s']):order_bad.append([r['flight_id'],'authority'])
        if r['arrival_gate_assigned_s'] is not None and (r['actual_arrival_s'] is None or r['arrival_gate_assigned_s']<r['actual_arrival_s']):order_bad.append([r['flight_id'],'gate_before_touchdown'])
    print('EVENTS',len(event_sequence),'FLIGHTS',Counter(r['outcome'] for r in flights),flush=True)
    csvout('flights.csv',flights);csvout('mission_events.csv',milestones)
    csvout('event_counts.csv',[{'kind':k,'count':v,'first_s':event_times[k][0],'last_s':event_times[k][-1]} for k,v in event_counts.most_common()])
    csvout('psu_decisions.csv',[{'node':a,'outcome':b,'reason':c,'count':n} for (a,b,c),n in decision_counts.most_common()])
    snap=load('pilot_status.json')['aircraft'];snapby={a['flight_id']:a for a in snap}
    incomplete=[]
    for r in flights:
        if r['gate_completed'] or r['actual_departure_s'] is None:continue
        a=snapby[r['flight_id']]
        incomplete.append({**{k:r[k] for k in ('flight_id','aircraft_id','origin','destination','outcome','phase','actual_departure_s','actual_arrival_s','observed_elapsed_s','post_touchdown_s','hold_s')},'native_model':a['flight_model'],'airborne':a['airborne'],'latitude':a['latitude_deg'],'longitude':a['longitude_deg'],'altitude_m':a['altitude_m'],'speed_mps':a['speed_mps'],'battery_pct':a['battery_pct'],'instruction':a['instruction'],'gate_assignment':a['gate_assignment'],'pending_following_flights':sum(x['aircraft_id']==r['aircraft_id'] and x['actual_departure_s'] is None for x in flights)})
    csvout('unfinished_flights.csv',incomplete)
    save('unfinished_details.json',incomplete)
    port_ids=sorted({r['origin'] for r in flights}|{r['destination'] for r in flights})
    ports_all=load('vertiports.json')['vertiports'];ports=[p for p in ports_all if p['id'] in port_ids]
    prior=load('saved_operating_snapshot.json')['metadata'];old={p['id']:p for p in prior['ports']}
    port_changes=[p['id'] for p in ports if p!={k:v for k,v in old[p['id']].items() if k!='layout'}]
    save('environment.json',{'ports':ports,'source_geometry_differs_from_preserved_prior':port_changes,'network':load('routes.json'),'profile_reference':prior['profile'],'policy':load('proximity/proximity.json')['policy']})
    port_status={p['vertiport_id']:p for p in load('facility_status.json')['vertiports']}
    port_rows=[]
    for p in ports:
        id=p['id'];incoming=[r for r in flights if r['destination']==id];outgoing=[r for r in flights if r['origin']==id]
        a=port_status[id]
        port_rows.append({'id':id,'name':p['name'],'latitude':p['latitude'],'longitude':p['longitude'],'planned_departures':len(outgoing),'departed':sum(r['actual_departure_s'] is not None for r in outgoing),'not_departed':sum(r['actual_departure_s'] is None for r in outgoing),'planned_arrivals':len(incoming),'touchdowns':sum(r['touchdown_completed'] for r in incoming),'gate_completed':sum(r['gate_completed'] for r in incoming),'completed_by_close':sum(r['completed_by_planned_close'] for r in incoming),'arrival_p95_s':stat(r['touch_delay_s'] for r in incoming)['p95'],'hold_total_s':sum(r['hold_s'] for r in incoming),'hold_current':a['holding'],'standing':a['standing'],'stand_ids':a['stands_taken'],'inbound_current':a['inbound'],'airborne_unfinished':sum(not r['touchdown_completed'] and r['actual_departure_s'] is not None for r in incoming),'ground_unfinished':sum(r['touchdown_completed'] and not r['gate_completed'] for r in incoming)})
    csvout('facilities.csv',port_rows)
    od=[]
    for a in port_ids:
        for b in port_ids:
            group=[r for r in flights if r['origin']==a and r['destination']==b]
            if group:od.append({'origin':a,'destination':b,'planned':len(group),'departed':sum(r['actual_departure_s'] is not None for r in group),'gate_completed':sum(r['gate_completed'] for r in group),'touchdowns':sum(r['touchdown_completed'] for r in group),'unfinished':sum(not r['gate_completed'] for r in group),'arrival_p95_s':stat(r['touch_delay_s'] for r in group)['p95']})
    csvout('od.csv',od)
    aircraft=[]
    for a in sorted({r['aircraft_id'] for r in flights}):
        group=[r for r in flights if r['aircraft_id']==a];aircraft.append({'aircraft':a,'seats':group[0]['seats'],'planned':len(group),'gate_completed':sum(r['gate_completed'] for r in group),'remaining':sum(not r['gate_completed'] for r in group),'unstarted':sum(r['actual_departure_s'] is None for r in group),'hold_s':sum(r['hold_s'] for r in group)})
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
    summary={'scenario_id':status['scenario_id'],'virtual_date':status['date'],'collected_state':status['state'],'start_s':start,'planned_close_s':close,'end_s':end,'elapsed_s':end-start,'planned':len(flights),'departed':event_counts['off_block'],'touchdowns':event_counts['touchdown'],'gate_completed':event_counts['in_block'],'pilot_failures':event_counts['pilot_failed'],'not_departed':sum(r['actual_departure_s'] is None for r in flights),'active_airborne':status['airborne'],'active_ground':status['active']-status['airborne'],'checkpoints':checkpoints,'last_in_block_s':max(event_times['in_block']),'last_takeoff_s':max(event_times['takeoff']),'last_touchdown_s':max(event_times['touchdown']),'no_completion_elapsed_s':end-max(event_times['in_block']),'planned_passengers':sum(r['passengers'] for r in flights),'gate_passengers':sum(r['passengers'] for r in flights if r['gate_completed']),'touchdown_passengers':sum(r['passengers'] for r in flights if r['touchdown_completed']),'passenger_metric_note':'Assigned passengers of milestone-completed flights; not independent observed passenger movement count.','departure_delay_s':stat(r['off_delay_s'] for r in flights),'arrival_delay_s':stat(r['touch_delay_s'] for r in flights),'gate_delay_s':stat(r['in_block_delay_s'] for r in flights),'actual_block_s':stat(r['actual_block_s'] for r in flights),'completed_hold_s':stat(r['hold_s'] for r in flights if r['gate_completed']),'all_hold_s':stat(r['hold_s'] for r in flights),'ongoing_airborne_hold_total_s':sum(r['hold_s'] for r in flights if r['phase']=='hold'),'touchdown_on_time_5min':sum(r['touch_delay_s'] is not None and r['touch_delay_s']<=300 for r in flights),'battery_warning_flights':{k:len(v) for k,v in energy_warnings.items()},'energy_deficit_flights':sum((r['energy_deficit_kwh'] or 0)>0 for r in flights),'current_active_energy_policy':sorted({a['energy']['policy'] for a in snap}),'event_counts':dict(event_counts),'geometry_changed_ports':port_changes,'incomplete_following_plans':sum(r['pending_following_flights'] for r in incomplete),'remaining_aircraft':len({r['aircraft_id'] for r in flights if r['actual_departure_s'] is None}),'procedure_order_violations':order_bad}
    prox=load('proximity/proximity.json');minimum=min(prox['pairs'],key=lambda p:p['minimum_3d']['distance_m'])
    summary['proximity_record']={k:v for k,v in prox.items() if k not in ('policy','pairs','flight_waits')}
    summary['source_minimum_pair']=minimum
    csvout('source_pair_minima.csv',[{'aircraft_a':r['aircraft_ids'][0],'aircraft_b':r['aircraft_ids'][1],'samples':r['samples'],**r['minimum_3d']} for r in prox['pairs']])
    critical={r['flight_id'] for r in incomplete}|set(minimum['minimum_3d']['flight_ids'])
    save('critical_event_timelines.json',{f:byflight[f] for f in critical})
    # Stream rounded historical tracks. No interpolation of missing aircraft.
    # Pair screen covers named airborne phases, not the original airborne flag,
    # which was not stored in tracks.jsonl. Counts are samples, never seconds.
    indices={a:i for i,a in enumerate(sorted({r['aircraft_id'] for r in flights}))}
    pair_min={};phase_counts=Counter();pair_count=0;frame_count=0;rows_count=0;first_time=None;last_time=None;max_gap=0
    timeline=[];frame=[];frame_time=None;route_points=defaultdict(list);trajectory_stats=defaultdict(lambda:{'rows':0,'distance_m':0.,'first_s':None,'last_s':None,'max_speed_mps':0.,'max_alt_m':-math.inf})
    prevflight={};flight_first_last={};replay_frames=[];last_replay=-math.inf;last_route={};critical_trace=[];around_min=[]
    min_t=minimum['minimum_3d']['time_s'];min_aircraft=set(minimum['aircraft_ids']);rounded_min=None
    hour_screen=Counter();next_timeline=start;exact_peaks={'air_phase_count':0,'active_recorded':0,'hold_phase_count':0}
    def consume(t,frame):
        nonlocal frame_count,first_time,last_time,max_gap,pair_count,last_replay,next_timeline,rounded_min
        if first_time is None:first_time=t
        if last_time is not None:max_gap=max(max_gap,t-last_time)
        last_time=t;frame_count+=1
        a=[r for r in frame if r['phase'] in AIR_PHASES]
        for k,vv in [('air_phase_count',len(a)),('active_recorded',len(frame)),('hold_phase_count',sum(r['phase']=='hold' for r in frame))]:
            if vv>exact_peaks[k]:exact_peaks[k]=vv;exact_peaks[k+'_time_s']=t
        if len(a)>1:
            coords=np.array([[math.radians(r['lat']),math.radians(r['lon']),r['alt']] for r in a])
            ii,jj=np.triu_indices(len(a),1);av,bv=coords[ii],coords[jj]
            hav=np.sin((av[:,0]-bv[:,0])/2)**2+np.cos(av[:,0])*np.cos(bv[:,0])*np.sin((av[:,1]-bv[:,1])/2)**2
            h=2*6371008.8*np.arcsin(np.sqrt(np.clip(hav,0,1)));v=np.abs(av[:,2]-bv[:,2]);d=np.hypot(h,v)
            imin=int(np.argmin(d));ra,rb=a[ii[imin]],a[jj[imin]]
            if rounded_min is None or float(d[imin])<rounded_min['distance_3d_m']:rounded_min={'time_s':t,'distance_3d_m':float(d[imin]),'horizontal_m':float(h[imin]),'vertical_m':float(v[imin]),'aircraft':[ra['aircraft_id'],rb['aircraft_id']],'flights':[ra['flight_id'],rb['flight_id']],'phases':[ra['phase'],rb['phase']]}
            mask=(h<120)&(v<45);hits=np.where(mask)[0];pair_count+=len(hits);hour_screen[int(t//3600)]+=len(hits)
            for k in hits:
                r1,r2=a[ii[k]],a[jj[k]];key=tuple(sorted((r1['aircraft_id'],r2['aircraft_id'])))
                z=pair_min.setdefault(key,{'aircraft_a':key[0],'aircraft_b':key[1],'screen_samples':0,'first_s':t,'last_s':t,'minimum_3d_m':math.inf})
                z['screen_samples']+=1;z['last_s']=t
                if d[k]<z['minimum_3d_m']:z.update(minimum_3d_m=float(d[k]),time_min_s=t,flight_a=r1['flight_id'],flight_b=r2['flight_id'],phase_a=r1['phase'],phase_b=r2['phase'])
                phase_counts[' / '.join(sorted((r1['phase'],r2['phase'])))]+=1
            if abs(t-min_t)<=40:
                aa={r['aircraft_id']:r for r in a}
                if min_aircraft<=set(aa):
                    u=[q for q in range(len(ii)) if {a[ii[q]]['aircraft_id'],a[jj[q]]['aircraft_id']}==min_aircraft]
                    if u:k=u[0];around_min.append({'time_s':t,'relative_s':t-min_t,'horizontal_m':float(h[k]),'vertical_m':float(v[k]),'distance_3d_m':float(d[k])})
        if t>=next_timeline:
            phases=Counter(r['phase'] for r in frame)
            timeline.append({'time_s':t,'active_recorded':len(frame),'air_phase_count':len(a),'hold_phase_count':phases['hold'],'gate_in_count':phases['gate_in'],'climb_count':phases['climb'],'cruise_count':phases['cruise'],'landing_count':phases['landing']})
            next_timeline=t+30
        if t-last_replay>=120 or abs(t-min_t)<3:
            replay_frames.append({'time_s':t,'states':frame});last_replay=t
        for r in frame:
            f=r['flight_id'];d=trajectory_stats[f];d['rows']+=1;d['last_s']=t;d['first_s']=t if d['first_s'] is None else d['first_s'];d['max_speed_mps']=max(d['max_speed_mps'],r['spd']);d['max_alt_m']=max(d['max_alt_m'],r['alt'])
            if f in prevflight:
                x=prevflight[f];la,lb=math.radians(r['lat']),math.radians(x['lat']);lo=math.radians(r['lon']-x['lon'])
                h=2*6371008.8*math.asin(math.sqrt(min(1.,math.sin((la-lb)/2)**2+math.cos(la)*math.cos(lb)*math.sin(lo/2)**2)))
                d['distance_m']+=math.hypot(h,r['alt']-x['alt'])
            prevflight[f]=r
            if t-last_route.get(f,-math.inf)>=20:
                route_points[f].append([t,r['lat'],r['lon'],r['alt'],r['phase']]);last_route[f]=t
            if f in critical and (abs(t-min_t)<60 or t-last_route.get('critical:'+f,-math.inf)>=30):
                critical_trace.append(r);last_route['critical:'+f]=t
    for line in (I/'recording/tracks.jsonl').open(encoding='utf-8'):
        r=json.loads(line);rows_count+=1;t=r['t']
        if frame_time is not None and t!=frame_time:
            consume(frame_time,frame);frame=[]
        frame_time=t;frame.append(r)
        if rows_count%500000==0:print('TRACKS',rows_count,'TIME',clock(t),flush=True)
    if frame:consume(frame_time,frame)
    csvout('track_flight_statistics.csv',[{'flight_id':f,**r} for f,r in trajectory_stats.items()])
    csvout('sample_timeline.csv',timeline);csvout('rounded_track_pair_screen.csv',sorted(pair_min.values(),key=lambda r:r['minimum_3d_m']))
    csvout('screen_phase_counts.csv',[{'phase_pair':k,'samples':v} for k,v in phase_counts.most_common()])
    csvout('screen_hourly.csv',[{'hour':k,'samples':v} for k,v in sorted(hour_screen.items())])
    csvout('minimum_pair_trace.csv',around_min);csvout('critical_tracks.csv',critical_trace)
    save('routes_observed.json',route_points)
    summary['trajectory']={'rows':rows_count,'declared_rows':status['recording']['rows'],'buffered_tail_rows':status['recording']['rows']-rows_count,'frames':frame_count,'first_s':first_time,'last_s':last_time,'max_gap_s':max_gap,'status_tail_gap_s':end-last_time,'air_phase_definition':sorted(AIR_PHASES),'pair_screen_samples':pair_count,'screen_pairs':len(pair_min),'rounded_minimum':rounded_min,'max_air_phase_count':max(r['air_phase_count'] for r in timeline),'max_recorded_active':max(r['active_recorded'] for r in timeline),'max_hold_phase_count':max(r['hold_phase_count'] for r in timeline)}
    summary['trajectory']['exact_frame_peaks']=exact_peaks
    summary['signed_arrival_delta_s']=summary['arrival_delay_s']
    summary['arrival_delay_s']=stat(max(0,r['touch_delay_s']) for r in flights if r['touch_delay_s'] is not None)
    summary['signed_gate_delta_s']=summary['gate_delay_s']
    summary['gate_delay_s']=stat(max(0,r['in_block_delay_s']) for r in flights if r['in_block_delay_s'] is not None)
    save('summary.json',summary)
    save('replay_data.json',{'scenario_id':status['scenario_id'],'summary':summary,'ports':ports,'frames':replay_frames,'minimum':minimum})
    quality={'status':'passed','scenario_id':status['scenario_id'],'plans_matched':1141,'mission_time_field_checks':field_checks,'raw_events':len(event_sequence),'event_sequence_contiguous':True,'raw_track_rows':rows_count,'declared_track_rows':status['recording']['rows'],'buffered_unread_tail_rows':status['recording']['rows']-rows_count,'first_track_s':first_time,'last_track_s':last_time,'snapshot_s':end,'procedure_event_violations':order_bad,'source_proximity_samples':prox['samples'],'source_proximity_last_s':prox['last_sample_s'],'notes':['Data integrity validation, not an operational suitability verdict.','Raw track rows use rounded positions and named phases; airborne flag not present.','Raw event takeoff marks native pilot start, not independently measured lift-off.','Analysis API completed means touchdown; status flights_completed means in-block.','Frozen tracks may omit buffered final seconds; capture preserves the original file bytes.']}
    save('qa/data_validation.json',quality)
    print('ANALYSIS_DONE',json.dumps({'gate':summary['gate_completed'],'touchdown':summary['touchdowns'],'checkpoints':checkpoints,'stall_hours':summary['no_completion_elapsed_s']/3600,'tracks':summary['trajectory']},ensure_ascii=False),flush=True)

if __name__=='__main__':main()
