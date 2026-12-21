"""Concept-level paired-visit reservation experiment; not AeroDT flight physics.

All durations are analyst assumptions, in seconds. A visit comprises one arrival,
one continuous stand occupancy, and one departure through the same access sector.
No aircraft position or actuator state is simulated. Calendars are half-open.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor
from bisect import bisect_left, bisect_right
from dataclasses import dataclass, asdict, replace
import csv
import json
import math
from pathlib import Path
import random
import statistics
import time

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'data/workspace/documents/20261007_vertiport_capacity'
LAYOUTS = {
    'compact': '중앙집중 공통회랑',
    'linear': '선형 공통유도로',
    'y_merge': 'Y형 공통합류',
    'twin': '2군 분산',
    'fan': '4갈래 분산',
    'ring': '단방향 순환',
    'compact_independent': '집중 독립경로',
}


@dataclass(frozen=True)
class Config:
    layout: str = 'fan'
    sectors: int = 4
    pads: int = 4
    stands: int = 12
    air_s: float = 60.0
    pad_s: float = 75.0
    turn_s: float = 600.0
    taxi_s: float = 30.0
    demand_mov_h: float = 120.0
    demand_peak_share: float = 0.0  # 0 means equal sector demand
    turn_cv: float = 0.0
    duration_h: float = 8.0
    measure_start_h: float = 2.0
    measure_end_h: float = 6.0
    seed: int = 1001
    closed_pad: int = -1
    closure_start_h: float = 3.0
    closure_end_h: float = 3.5


class Calendar:
    def __init__(self):
        self.starts = []
        self.ends = []

    def conflict_end(self, start, end):
        i = bisect_right(self.starts, start) - 1
        if i >= 0 and self.ends[i] > start + 1e-8:
            return self.ends[i]
        i += 1
        if i < len(self.starts) and self.starts[i] < end - 1e-8:
            return self.ends[i]
        return None

    def reserve(self, start, end):
        assert end > start
        assert self.conflict_end(start, end) is None
        i = bisect_left(self.starts, start)
        self.starts.insert(i, start)
        self.ends.insert(i, end)


class ReservationStudy:
    def __init__(self, config):
        self.c = config
        self.calendars = {}
        self.records = []
        self.max_search_iterations = 0
        if config.closed_pad >= 0:
            self.cal(f'pad:{config.closed_pad}').reserve(
                config.closure_start_h * 3600, config.closure_end_h * 3600)

    def cal(self, name):
        if name not in self.calendars:
            self.calendars[name] = Calendar()
        return self.calendars[name]

    def group_count(self):
        if self.c.layout == 'twin':
            return min(2, self.c.sectors, self.c.pads)
        if self.c.layout in ('fan', 'ring'):
            return min(self.c.pads, self.c.sectors)
        return 1

    def candidates(self, sector):
        g = self.group_count()
        return [p for p in range(self.c.pads) if p % g == sector % g]

    def stands_for(self, pad):
        g = self.group_count()
        return [s for s in range(self.c.stands) if s % g == pad % g]

    def taxi_parts(self, pad):
        if self.c.layout in ('compact', 'linear'):
            return [('taxi:shared', 0.0, 45.0)]
        if self.c.layout == 'ring':
            return [(f'ring:{pad}', 0.0, self.c.taxi_s),
                    (f'ring:{(pad+1) % self.c.pads}', self.c.taxi_s, self.c.taxi_s)]
        return [(f'taxi:{pad}', 0.0, self.c.taxi_s)]

    def path(self, pad, sector, arrival):
        c = self.c
        taxi = self.taxi_parts(pad)
        taxi_span = max(o+d for _, o, d in taxi)
        ao = 0.0 if arrival else taxi_span + c.pad_s
        po = c.air_s if arrival else taxi_span
        to = c.air_s+c.pad_s if arrival else 0.0
        path = [(f'air:{sector}', ao, c.air_s), (f'pad:{pad}', po, c.pad_s)]
        if c.layout in ('compact', 'y_merge'):
            path.append(('air:common', ao, c.air_s))
        if c.layout == 'twin':
            path.append((f'air:cluster:{pad % 2}', ao, c.air_s))
        path.extend((r, to+o, d) for r, o, d in taxi)
        return path, c.air_s+c.pad_s+taxi_span, taxi_span

    def earliest(self, start, path):
        t = start
        for _ in range(100000):
            shift = t
            for r, o, d in path:
                end = self.cal(r).conflict_end(t+o, t+o+d)
                if end is not None:
                    shift = max(shift, end-o)
            if shift <= t+1e-8:
                return t
            t = shift
        raise RuntimeError('path search did not converge')

    def schedule(self, visit_id, requested, sector, turnaround):
        best = None
        for pad in self.candidates(sector):
            ap, span, taxi_span = self.path(pad, sector, True)
            dp, dspan, _ = self.path(pad, sector, False)
            t = requested
            for n in range(100000):
                a = self.earliest(t, ap)
                stand_in = a+span
                ready = stand_in+turnaround
                departure = self.earliest(ready, dp)
                # Both phases share this visit's physical stand. Reserve until off-block.
                ends = []
                free = []
                for stand in self.stands_for(pad):
                    end = self.cal(f'stand:{stand}').conflict_end(stand_in, departure)
                    if end is None:
                        free.append(stand)
                    else:
                        ends.append(end)
                if free:
                    item = (a, departure, pad, free[0], ap, dp, span, taxi_span, ready)
                    if best is None or item[:4] < best[:4]:
                        best = item
                    self.max_search_iterations = max(self.max_search_iterations, n+1)
                    break
                assert ends
                t = max(a+1e-6, min(ends)-span)
            else:
                raise RuntimeError('stand search did not converge')
        a, d, pad, stand, ap, dp, span, taxi_span, ready = best
        for path, start in ((ap, a), (dp, d)):
            for r, o, dur in path:
                self.cal(r).reserve(start+o, start+o+dur)
        self.cal(f'stand:{stand}').reserve(a+span, d)
        self.records.append({
            'visit': visit_id, 'sector': sector, 'pad': pad, 'stand': stand,
            'requested_arrival_s': requested, 'arrival_entry_s': a,
            'arrival_event_s': a+self.c.air_s, 'stand_in_s': a+span,
            'departure_ready_s': ready, 'departure_start_s': d,
            'departure_event_s': d+taxi_span+self.c.pad_s,
            'arrival_delay_s': a-requested, 'departure_delay_s': d-ready,
            'turn_s': turnaround,
        })

    def run(self, return_detail=False):
        c = self.c
        # Separate RNG streams retain paired requests across layouts and conditions.
        rng = random.Random(c.seed)
        srng = random.Random(c.seed+100000)
        trng = random.Random(c.seed+200000)
        weights = [1/c.sectors]*c.sectors
        if c.demand_peak_share and c.sectors > 1:
            weights = [c.demand_peak_share]+[(1-c.demand_peak_share)/(c.sectors-1)]*(c.sectors-1)
        requested = 0.0
        i = 0
        while True:
            requested += rng.expovariate(c.demand_mov_h/7200)
            if requested >= c.duration_h*3600:
                break
            sector = srng.choices(range(c.sectors), weights)[0]
            turn = c.turn_s
            if c.turn_cv:
                sigma = math.sqrt(math.log1p(c.turn_cv**2))
                turn = trng.lognormvariate(math.log(c.turn_s)-sigma*sigma/2, sigma)
            self.schedule(i, requested, sector, turn)
            i += 1
        lo, hi = c.measure_start_h*3600, c.measure_end_h*3600
        cohort = [r for r in self.records if lo <= r['requested_arrival_s'] < hi]
        completed = sum(lo <= r[key] < hi for r in self.records
                        for key in ('arrival_event_s', 'departure_event_s'))
        arrival_delays = [r['arrival_delay_s'] for r in cohort]
        departure_delays = [r['departure_delay_s'] for r in cohort]
        delays = arrival_delays+departure_delays
        def percentile(v, q):
            v = sorted(v)
            if not v:
                return 0.0
            p = (len(v)-1)*q
            a = int(p)
            return v[a]+(v[min(a+1, len(v)-1)]-v[a])*(p-a)
        def q(t):
            return sum(r['requested_arrival_s'] <= t < r['arrival_entry_s'] for r in self.records)
        result = {**asdict(c),
            'visits': len(self.records), 'cohort_visits': len(cohort),
            'throughput_mov_h': completed/(c.measure_end_h-c.measure_start_h),
            'mean_delay_s': statistics.mean(delays) if delays else 0.0,
            'p95_delay_s': percentile(delays, 0.95),
            'p95_arrival_delay_s': percentile(arrival_delays, 0.95),
            'p95_departure_delay_s': percentile(departure_delays, 0.95),
            'late_fraction': sum(x>300 for x in delays)/max(1,len(delays)),
            'origin_backlog_6h': q(hi),
            'origin_backlog_growth_per_h': (q(hi)-q(lo))/(c.measure_end_h-c.measure_start_h),
            'max_search_iterations': self.max_search_iterations,
        }
        if return_detail:
            return result, self.records, self.calendars
        return result


def upper_bound(c: Config):
    """Balanced workload bound; not a claim of achievable stochastic capacity."""
    bounds = {
        'pad': c.pads*3600/c.pad_s,
        'stand': 2*c.stands*3600/c.turn_s,
        'access': c.sectors*3600/c.air_s,
        'taxi': c.pads*3600/c.taxi_s,
        'merge': float('inf'),
    }
    if c.layout in ('compact', 'linear'):
        bounds['taxi'] = 3600/45
    if c.layout == 'ring':
        bounds['taxi'] = c.pads*3600/(2*c.taxi_s)
    if c.layout in ('compact','y_merge'):
        bounds['merge'] = 3600/c.air_s
    if c.layout == 'twin':
        bounds['merge'] = 2*3600/c.air_s
    return min(bounds.values()), bounds


def write_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('w', encoding='utf-8-sig', newline='') as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


def run_config(c):
    return ReservationStudy(c).run()


def self_check():
    cal = Calendar()
    cal.reserve(10,20)
    cal.reserve(20,30)
    assert cal.conflict_end(0,10) is None
    assert cal.conflict_end(9,11) == 20
    assert cal.conflict_end(29,31) == 30
    assert cal.conflict_end(30,40) is None
    # Analytic limiting cases make the result interpretable independently of code.
    assert upper_bound(Config(layout='compact', sectors=8))[0] == 60
    assert upper_bound(Config(layout='linear', sectors=4))[0] == 80
    assert upper_bound(Config(layout='fan', sectors=1))[0] == 60
    assert upper_bound(Config(layout='fan', sectors=4))[0] == 144
    audits = []
    for layout in LAYOUTS:
        study = ReservationStudy(Config(layout=layout, demand_mov_h=180))
        result, records, calendars = study.run(True)
        assert len(records)>0
        for name, cal in calendars.items():
            assert all(a<=b+1e-8 for a,b in zip(cal.ends,cal.starts[1:])),name
        assert all(r['arrival_entry_s']>=r['requested_arrival_s'] for r in records)
        assert all(r['departure_start_s']>=r['stand_in_s']+r['turn_s']-1e-8 for r in records)
        assert len({r['visit'] for r in records})==len(records)
        audits.append({'layout':layout,'visits':len(records),'resources':len(calendars),'overlaps':0})
    # Identical conflict graphs must not receive a reward for a cosmetic shape name.
    a=ReservationStudy(Config(layout='y_merge',sectors=1,demand_mov_h=60)).run()
    b=ReservationStudy(Config(layout='compact_independent',sectors=1,demand_mov_h=60)).run()
    assert a['throughput_mov_h']==b['throughput_mov_h']
    assert abs(a['p95_delay_s']-b['p95_delay_s'])<1e-7
    return {'status':'passed','checks':['half_open_intervals','analytic_bottlenecks','all_resource_non_overlap',
             'paired_visit_conservation','stand_turnaround','identical_graph_equivalence'], 'audits':audits}


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--quick',action='store_true')
    args=p.parse_args()
    OUT.mkdir(parents=True,exist_ok=True)
    start=time.perf_counter()
    qa=self_check()
    (OUT/'model_validation.json').write_text(json.dumps(qa,ensure_ascii=False,indent=2),encoding='utf-8')
    print('model invariant checks passed',flush=True)
    seeds=range(1001,1004) if args.quick else range(1001,1021)
    rows=[]
    with ProcessPoolExecutor(max_workers=4) as pool:
        for layout in LAYOUTS:
            configs=[Config(layout=layout,sectors=k,demand_mov_h=demand,seed=seed)
                     for k in (1,2,4,8) for demand in (30,60,90,120,150,180) for seed in seeds]
            rows.extend(pool.map(run_config,configs,chunksize=3))
            write_csv(OUT/'data/main_runs.csv',rows)
            print(f'{layout}: {len(rows)} runs, {time.perf_counter()-start:.1f}s',flush=True)
    write_csv(OUT/'data/main_runs.csv',rows)
    sens=[]
    cases=[]
    for layout in ('compact','twin','fan','compact_independent'):
        for h in (45,60,90,120):
            cases.append(('air_headway',str(h),Config(layout=layout,air_s=h)))
        for turn in (360,600,900,1200):
            cases.append(('turnaround',str(turn),Config(layout=layout,turn_s=turn)))
        for share in (.25,.4,.6,.8):
            cases.append(('direction_imbalance',str(share),Config(layout=layout,demand_peak_share=share)))
        for cv in (0,.3,.6):
            cases.append(('turnaround_variability',str(cv),Config(layout=layout,turn_cv=cv)))
        cases.append(('closure','pad0_30min',Config(layout=layout,closed_pad=0)))
    configs=[replace(c,seed=seed) for _,_,c in cases for seed in seeds]
    labels=[(kind,value) for kind,value,_ in cases for _ in seeds]
    with ProcessPoolExecutor(max_workers=4) as pool:
        for (kind,value),result in zip(labels,pool.map(run_config,configs,chunksize=3)):
            sens.append({'factor':kind,'factor_value':value,**result})
    write_csv(OUT/'data/sensitivity_runs.csv',sens)
    detail=[]
    for layout in LAYOUTS:
        result,records,cals=ReservationStudy(Config(layout=layout)).run(True)
        write_csv(OUT/f'data/example_{layout}.csv',records)
        detail.append(result)
    write_csv(OUT/'data/example_metrics.csv',detail)
    meta={'date':'2026-10-07','classification':'analyst_assumption_reservation_model_not_flight_simulation',
          'main_runs':len(rows),'sensitivity_runs':len(sens),'seeds':list(seeds),
          'config_defaults':asdict(Config()),'layouts':LAYOUTS,
          'elapsed_s':time.perf_counter()-start,'python_file':'project_support/vertiport_capacity_study/capacity_model.py'}
    (OUT/'experiment.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(meta,ensure_ascii=False),flush=True)


if __name__=='__main__':
    main()
