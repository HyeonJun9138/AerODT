"""Compare matching recorded milestones, without calibrating live planning."""
from collections import defaultdict
from solutions.aam.integrated_operations.mission.operations_waits import finite_time, statistics

METRICS = {
    'off_block_to_touchdown': ('off_block_s', 'touchdown_s', 'off_block', 'touchdown'),
    'touchdown_to_in_block': ('touchdown_s', 'in_block_s', 'touchdown', 'in_block'),
    'block': ('off_block_s', 'in_block_s', 'off_block', 'in_block'),
}


def _duration(start, end):
    return end-start if finite_time(start) and finite_time(end) and end >= start else None


def analyze_plan_fit(facts, waits):
    output, chains = {}, defaultdict(list)
    now = facts['meta']['observed_s']
    for f, p in facts['plans'].items():
        events = facts['events'][f]
        times = {}
        for e in events: times.setdefault(e['kind'], e['time_s'])
        excluded = []
        if any(e['kind'] in ('pilot_failed', 'cancelled') for e in events): excluded.append('failed_or_cancelled')
        if p.get('manual') or any(e.get('manual') or 'manual' in str(e['kind']) or
                str(e.get('source', '')).startswith('manual') for e in events): excluded.append('manual')
        if f in facts['quality']['affected_flights']: excluded.append('record_quality')
        if waits[f]['total_s'] > 0: excluded.append('recorded_wait')
        if facts['meta'].get('engine') != 'native': excluded.append('not_native')
        milestones = [times[k] for k in ('off_block','takeoff','touchdown','in_block') if k in times]
        bad_order = milestones != sorted(milestones)
        if bad_order: excluded.append('milestone_order')
        if any(e.get('fato') and p.get(field) and e['fato'] != p[field]
               for kind,field in (('takeoff','departure_fato'),('touchdown','arrival_fato')) for e in events if e['kind']==kind):
            excluded.append('fato_reassigned')
        metrics = {}
        for name, (ps, pe, start, end) in METRICS.items():
            planned = _duration(p.get(ps), p.get(pe))
            actual = _duration(times.get(start), times.get(end)) if not bad_order else None
            ongoing = start in times and end not in times and not bad_order and 'failed_or_cancelled' not in excluded
            scheduled = start not in times and end not in times and finite_time(p.get(ps)) and p[ps]>now and not bad_order
            metrics[name] = dict(planned_s=planned, actual_s=actual,
                delta_s=actual-planned if actual is not None and planned is not None else None,
                elapsed_lower_bound_s=now-times[start] if ongoing else None,
                status='completed' if actual is not None else 'ongoing' if ongoing else 'scheduled' if scheduled else 'unavailable')
        off = times.get('off_block')
        output[f] = dict(flight_id=f, aircraft_id=p['aircraft_id'], origin=p['origin'], destination=p['destination'],
            seats=p.get('seats'), metrics=metrics, connection=None, exclusions=excluded,
            departure_delay_s=off-p['off_block_s'] if off is not None and finite_time(p.get('off_block_s')) else None,
            quality=dict(condition_verified=False, milestone_order_invalid=bad_order, note='경로, 정책 조건 일치와 정상 소요는 별도 검증 필요'),
            evidence=[{k:e[k] for k in ('kind','time_s','event_sequence','flight_id') if k in e} for e in events
                      if e['kind'] in ('off_block','touchdown','in_block','cancelled','pilot_failed')])
        chains[p['aircraft_id']].append((f, p, times))
    for chain in chains.values():
        chain.sort(key=lambda x:(x[1]['off_block_s'] if finite_time(x[1].get('off_block_s')) else float('inf'), x[0]))
        for previous, current in zip(chain, chain[1:]):
            pf, pp, pt = previous
            cf, cp, ct = current
            off, ready, arrived = cp.get('off_block_s'), pp.get('turnaround_s'), pt.get('in_block')
            output[cf]['connection'] = dict(previous_flight_id=pf, flight_id=cf,
                planned_margin_s=off-ready if finite_time(off) and finite_time(ready) else None,
                arrival_overlap_lower_bound_s=max(0, arrived-off) if finite_time(arrived) and finite_time(off) else None,
                actual_turnaround_ready_s=None, previous_in_block_s=arrived,
                note='이전 도착으로 소진된 여유의 하한이며 실제 충전과 승하차 완료 시각이 아닙니다.')
    return output


def summarize_plan_fit(rows):
    groups = defaultdict(list)
    for r in rows: groups[(r['origin'], r['destination'], r['seats'])].append(r)
    summaries = []
    for (origin, destination, seats), members in groups.items():
        metrics = {}
        for name in METRICS:
            completed = [r['metrics'][name] for r in members if r['metrics'][name]['status']=='completed'
                         and not set(r['exclusions']) & {'failed_or_cancelled','record_quality','milestone_order'}]
            metrics[name] = dict(actual=statistics(m['actual_s'] for m in completed),
                delta=statistics(m['delta_s'] for m in completed if m['delta_s'] is not None),
                planned=statistics(m['planned_s'] for m in completed if m['planned_s'] is not None),
                ongoing_sorties=sum(r['metrics'][name]['status']=='ongoing' for r in members),
                scheduled_sorties=sum(r['metrics'][name]['status']=='scheduled' for r in members),
                missing_sorties=sum(r['metrics'][name]['status']=='unavailable' for r in members))
        summaries.append(dict(origin=origin, destination=destination, seats=seats, sorties=len(members),
            metrics=metrics, excluded_from_calibration_sorties=sum(bool(r['exclusions']) for r in members),
            calibration_verified=False, sample_flight_ids=[r['flight_id'] for r in members[:20]]))
    return dict(groups=summaries, connections=[r['connection'] for r in rows if r['connection']],
        coverage=dict(selected_sorties=len(rows), minimum_sample_sorties=5,
                      quality_limited_sorties=sum(bool(set(r['exclusions']) & {'record_quality','milestone_order'}) for r in rows),
                      excluded_sorties=sum(bool(r['exclusions']) for r in rows)),
        provisional=any(any(m['status']=='ongoing' for m in r['metrics'].values()) for r in rows))
