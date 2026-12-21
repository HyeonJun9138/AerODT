"""Read-only reproducible diagnostics benchmark. Never contacts a runtime server."""
import argparse
import json
from pathlib import Path
import time
import tracemalloc

from solutions.aam.integrated_operations.mission.operations_analysis import build_report
from solutions.aam.integrated_operations.mission.operations_diagnostics import build_diagnostics, select_diagnostics


def synthetic_source(count):
    plans, events = [], []
    for i in range(count):
        flight = f'F{i}'
        off = 100+(i//200)*1000
        plans.append(dict(flight_id=flight, aircraft_id=f'A{i%200}', origin='V1', destination='V2',
            seats=6, passengers=4, off_block_s=off, touchdown_s=off+700, in_block_s=off+800, turnaround_s=off+900))
        for kind, at in [('off_block', off), ('hold', off+100)]:
            events.append(dict(kind=kind, flight_id=flight, time_s=at, event_sequence=len(events)+1))
        if i % 10:
            for kind, at in [('hold_released',off+200),('touchdown',off+750),('in_block',off+830)]:
                events.append(dict(kind=kind, flight_id=flight, time_s=at, event_sequence=len(events)+1))
    return dict(schema_version=1, meta=dict(scenario_id='synthetic', observed_s=1000+(count//200)*1000,
        start_s=0, planned_end_s=1000+(count//200)*1000, engine='native', state='paused'),
        plans=plans, events=events, facilities={'V1':'출발','V2':'도착'})


def verify(source, measure_memory=True):
    def measure(function):
        if measure_memory: tracemalloc.start()
        started = time.perf_counter(); result = function()
        elapsed = time.perf_counter()-started
        peak = tracemalloc.get_traced_memory()[1] if measure_memory else None
        if measure_memory: tracemalloc.stop()
        return result, dict(elapsed_s=round(elapsed,4), peak_bytes=peak)
    report, baseline = measure(lambda: build_report(source))
    result, cold = measure(lambda: build_diagnostics(source, report))
    selected, warm = measure(lambda: select_diagnostics(result, page_size=100))
    return dict(flights=len(source['plans']), events=len(source['events']), baseline=baseline,
        diagnostics_cold=cold, diagnostics_warm=warm, diagnostics=selected)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--source',type=Path)
    group.add_argument('--synthetic-flights',type=int)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    if args.output.exists(): parser.error('출력 파일이 이미 있습니다. 다른 경로를 지정하세요.')
    if args.synthetic_flights is not None and args.synthetic_flights < 1: parser.error('편수는 양수여야 합니다.')
    source=json.loads(args.source.read_text(encoding='utf-8')) if args.source else synthetic_source(args.synthetic_flights)
    result=verify(source)
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open('x',encoding='utf-8') as stream:
        json.dump(result,stream,ensure_ascii=False,indent=2,allow_nan=False)
    print(json.dumps({k:v for k,v in result.items() if k!='diagnostics'},ensure_ascii=False))


if __name__=='__main__': main()
