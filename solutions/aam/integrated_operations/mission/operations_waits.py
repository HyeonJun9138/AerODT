"""Read-only instruction intervals; these are not pad occupancy or causal loss."""
from collections import Counter, defaultdict
import hashlib
import json
import math

from solutions.aam.integrated_operations.mission.operations_analysis import percentile


def finite_time(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value >= 0


def statistics(values):
    values = list(values)
    return dict(count=len(values), mean_s=round(sum(values)/len(values), 1) if values else None,
                p50_s=percentile(values, .5), p80_s=percentile(values, .8),
                p95_s=percentile(values, .95), max_s=round(max(values), 1) if values else None)


def prepare_facts(source, report):
    now = source['meta'].get('observed_s')
    if not finite_time(now):
        raise ValueError('관측 시각이 올바르지 않습니다.')
    plans = {p['flight_id']: p for p in source['plans']}
    events = {flight: [] for flight in plans}
    counts, issues, affected = Counter(), [], set()
    def issue(code, flights=()):
        counts[code] += 1
        affected.update(f for f in flights if f in plans)
        if len(issues) < 100:
            issues.append(dict(code=code, flight_ids=sorted(set(flights))))
    seen, sequences, conflicts = set(), {}, set()
    candidates = []
    for index, e in enumerate(source.get('events', ())):
        if not isinstance(e, dict):
            issue('invalid_event'); continue
        flight = e.get('flight_id')
        if (not isinstance(flight, str) or not isinstance(e.get('kind'), str) or not e['kind'] or
                any(e.get(k) is not None and not isinstance(e[k], str) for k in ('node','outcome','action'))):
            issue('invalid_event', [flight] if isinstance(flight, str) else []); continue
        if not finite_time(e.get('time_s')):
            issue('invalid_time', [flight] if flight else []); continue
        if e['time_s'] > now:
            continue
        if flight not in plans:
            issue('unknown_flight'); continue
        signature = hashlib.sha256(json.dumps(e, sort_keys=True, ensure_ascii=False).encode('utf-8')).digest()
        if signature in seen:
            issue('duplicate'); continue
        seen.add(signature)
        seq = e.get('event_sequence')
        if seq is not None and (type(seq) is not int or seq <= 0):
            issue('invalid_sequence', [flight]); continue
        if seq is not None:
            if seq in sequences:
                if seq not in conflicts:
                    issue('sequence_conflict', [flight, sequences[seq][1]])
                affected.add(flight)
                conflicts.add(seq)
            else:
                sequences[seq] = (signature, flight)
        candidates.append((index, e))
    ambiguous = set()
    groups = defaultdict(list)
    def transition(e):
        kind = e['kind']
        if kind == 'psu_decision': return e.get('node', ''), e.get('outcome')
        if kind in ('hold', 'hold_released'): return 'airborne_hold', kind
        if kind == 'ground_decision': return 'ground', e.get('action')
        return None, None
    for _, e in candidates:
        channel, state = transition(e)
        if e.get('event_sequence') not in conflicts and channel is not None:
            groups[(e['flight_id'], e['time_s'], channel)].append((e, state))
    for key, rows in groups.items():
        if len({state for _,state in rows}) > 1 and any(e.get('event_sequence') is None for e,_ in rows):
            ambiguous.add(key); issue('ambiguous_order', [key[0]])
    for index, e in candidates:
        if e.get('event_sequence') in conflicts or (e['flight_id'], e['time_s'], transition(e)[0]) in ambiguous:
            continue
        events[e['flight_id']].append(e)
    for rows in events.values():
        rows.sort(key=lambda e: (e['time_s'], e.get('event_sequence') or 0))
    return dict(meta=dict(source['meta']), plans=plans, events=events,
                rows={r['flight_id']: r for r in report.get('sorties', ())},
                quality=dict(counts=dict(counts), issues=issues, affected_flights=sorted(affected),
                             legacy=bool(source['meta'].get('legacy')),
                             evidence_scope='recorded_instructions_not_physical_occupancy'))


def evidence(event):
    return {key: event.get(key) for key in ('event_sequence', 'kind', 'time_s', 'flight_id',
                                           'node', 'outcome', 'reason') if event.get(key) is not None}


def causes(event):
    """Structured blocker reasons first; explicit Korean compatibility fallbacks."""
    found = set()
    for b in event.get('blockers') or []:
        if not isinstance(b, dict):
            continue
        reason = str(b.get('reason', ''))
        if 'terminal' in reason: found.add('terminal_protection')
        elif 'pad' in reason or 'fato' in reason: found.add('pad_occupancy')
        elif 'ground' in reason: found.add('ground_conflict')
        elif 'stand' in reason or 'gate' in reason: found.add('arrival_stand')
        elif 'traffic' in reason or 'separation' in reason: found.add('traffic_separation')
    if found:
        return sorted(found)
    reason, node = str(event.get('reason', '')), str(event.get('node', ''))
    if '대기점' in reason: return ['destination_admission']
    if '충전기' in reason and ('없' in reason or '대기' in reason): return ['charging']
    if node == 'arrival_gate_after_touchdown': return ['arrival_stand']
    if event['kind'] == 'ground_decision': return ['ground_conflict']
    if node.startswith('slot_'): return ['slot_sequence']
    if node.startswith('terminal_'): return ['terminal_protection']
    if event['kind'] == 'hold': return ['airborne_hold']
    return ['unknown']


def _legacy(events, now):
    """Keep the old terminal definition, including unresolved cross-node waits."""
    opened, result = {}, []
    for e in events:
        node = str(e.get('node', ''))
        if e['kind'] != 'psu_decision' or not node.startswith('terminal_') or not e.get('vertiport') or not e.get('fato'):
            continue
        if e.get('outcome') != 'hold' and node in opened:
            begin = opened.pop(node)
            result.append(dict(vertiport=begin['vertiport'], fato=begin['fato'],
                operation=node.removeprefix('terminal_'), wait_s=e['time_s']-begin['time_s'], ongoing=False))
        if e.get('outcome') == 'hold': opened.setdefault(node, e)
    for node, begin in opened.items():
        result.append(dict(vertiport=begin['vertiport'], fato=begin['fato'],
            operation=node.removeprefix('terminal_'), wait_s=max(0, now-begin['time_s']), ongoing=True))
    return result


def analyze_waits(facts):
    output, now = {}, facts['meta']['observed_s']
    for flight, plan in facts['plans'].items():
        events = facts['events'][flight]
        opened, intervals, local_issues = {}, [], []
        phase, last, stopped = 'predeparture', 0, False
        def segment(end):
            nonlocal last
            if end > last and opened:
                entries = list(opened.values())
                kinds = sorted({cause for r in entries for cause in r['causes']})
                attribution = 'mixed' if len(kinds) > 1 else ('last_instruction' if any(r['uncertain'] for r in entries) else 'recorded')
                intervals.append(dict(start_s=last, end_s=end, domain=phase, causes=kinds,
                    attribution=attribution, end_kind='transition',
                    evidence=[evidence(r['event']) for r in entries]))
            last = end
        def emit(end):
            # Rehearsal/older records can encode a finite hold in one event.
            while opened:
                expiry = min((r['expires_at'] for r in opened.values() if r.get('expires_at') is not None), default=None)
                if expiry is None or expiry > end: break
                segment(expiry)
                for key in [k for k,r in opened.items() if r.get('expires_at') == expiry]: opened.pop(key)
                if intervals and intervals[-1]['end_s'] == expiry: intervals[-1]['end_kind'] = 'recorded_duration'
            segment(end)
        for e in events:
            at, kind = e['time_s'], e['kind']
            if kind not in ('cancelled','pilot_failed','in_block','off_block','takeoff','touchdown',
                            'psu_decision','hold','hold_released','ground_decision'):
                continue
            if kind == 'psu_decision' and e.get('node') == 'allocate': continue
            emit(at)
            if stopped: continue
            if kind in ('cancelled', 'pilot_failed', 'in_block'):
                opened.clear(); stopped = True
                if intervals and intervals[-1]['end_s'] == at: intervals[-1]['end_kind'] = kind
                continue
            if kind in ('off_block', 'takeoff', 'touchdown'):
                opened.clear()
                phase = {'off_block':'departure_ground', 'takeoff':'airborne', 'touchdown':'arrival_ground'}[kind]
                if intervals and intervals[-1]['end_s'] == at: intervals[-1]['end_kind'] = kind
                continue
            key, hold, release = None, False, False
            if kind == 'psu_decision':
                node = str(e.get('node', ''))
                if node == 'allocate': continue
                key = node
                hold = e.get('outcome') in ('hold', 'holding')
                release = e.get('outcome') in ('granted', 'released', 'assigned')
            elif kind in ('hold', 'hold_released'):
                key, hold, release = 'airborne_hold', kind == 'hold', kind == 'hold_released'
            elif kind == 'ground_decision':
                key = 'ground'
                hold = e.get('action') in ('ground_hold', 'hold', 'ground_wait')
                release = e.get('action') in ('ground_taxi', 'taxi', 'ground_move')
            if not key: continue
            if hold:
                if key not in opened and kind == 'psu_decision':
                    for old in opened.values():
                        if old['event']['kind'] == 'psu_decision': old['uncertain'] = True
                duration = e.get('seconds') if kind == 'hold' else None
                opened[key] = dict(event=e, causes=causes(e), uncertain=False,
                    expires_at=at+duration if finite_time(duration) else None)
            elif release:
                if key not in opened:
                    # A grant may be the first event: not evidence of missing waiting.
                    if kind == 'hold_released': local_issues.append('orphan_release')
                opened.pop(key, None)
                if intervals and intervals[-1]['end_s'] == at: intervals[-1]['end_kind'] = 'released'
        emit(now)
        ongoing = 0.0
        if opened and intervals:
            # Only the uninterrupted final waiting episode is right-censored.
            boundary = now
            for interval in reversed(intervals):
                if interval['end_s'] != boundary: break
                interval['end_kind'] = 'observed_cutoff'
                ongoing += interval['end_s']-interval['start_s']
                boundary = interval['start_s']
        total = sum(i['end_s']-i['start_s'] for i in intervals)
        output[flight] = dict(flight_id=flight, aircraft_id=plan['aircraft_id'], origin=plan['origin'],
            destination=plan['destination'], intervals=intervals, total_s=total, completed_s=total-ongoing,
            ongoing_s=ongoing, legacy_terminal=_legacy(events, now), quality=local_issues,
            evidence_uncertain=flight in facts['quality']['affected_flights'])
    return output


def summarize_waits(rows):
    affected = [r for r in rows if r['total_s'] > 0]
    causes_total, pads = defaultdict(float), {}
    for r in rows:
        for i in r['intervals']:
            key = 'mixed' if len(i['causes']) > 1 else i['causes'][0]
            if i['attribution'] == 'last_instruction': key = 'unknown'
            causes_total[key] += i['end_s']-i['start_s']
        grouped = defaultdict(list)
        for item in r['legacy_terminal']:
            grouped[(item['vertiport'], item['fato'], item['operation'])].append(item)
        for key, items in grouped.items():
            p = pads.setdefault(key, dict(vertiport=key[0], fato=key[1], operation=key[2], rows=[]))
            p['rows'].append(dict(flight_id=r['flight_id'], aircraft_id=r['aircraft_id'],
                                 wait_s=sum(i['wait_s'] for i in items), ongoing=any(i['ongoing'] for i in items)))
    fato_rows = []
    for p in pads.values():
        waits = p.pop('rows')
        fato_rows.append({**p, 'total_s': round(sum(r['wait_s'] for r in waits), 1),
            'affected_sorties': len(waits), 'affected_aircraft': len({r['aircraft_id'] for r in waits}),
            'ongoing_sorties': sum(r['ongoing'] for r in waits),
            'observed': statistics(r['wait_s'] for r in waits),
            'completed': statistics(r['wait_s'] for r in waits if not r['ongoing'])})
    return dict(wait_summary=dict(total_s=round(sum(r['total_s'] for r in rows), 1),
        completed_s=round(sum(r['completed_s'] for r in rows), 1), ongoing_s=round(sum(r['ongoing_s'] for r in rows), 1),
        affected_sorties=len(affected), affected_aircraft=len({r['aircraft_id'] for r in affected}),
        ongoing_sorties=sum(r['ongoing_s'] > 0 for r in affected),
        observed=statistics(r['total_s'] for r in affected),
        completed=statistics(r['total_s'] for r in affected if r['ongoing_s'] == 0)),
        cause_rows=[dict(code=k, total_s=round(v, 1)) for k,v in sorted(causes_total.items(), key=lambda x:-x[1])],
        fato_rows=sorted(fato_rows, key=lambda p:-p['total_s']))
