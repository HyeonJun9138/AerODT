"""Measure an operator-selected cruise demand without imposing a model speed cap."""
import argparse
import json
import math
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[3];sys.path.insert(0,str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
from digital_twin.model_library import vehicle_flight_models
from project_support.tests.web_live.test_flight_plan import plan
from user_application.uam_mission.vehicle_execution import manual_for_plan


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--knots',type=float,default=130)
    args=parser.parse_args();target=args.knots*.514444;all_passed=True
    for asset in ('kp2a','projectairsim_airtaxi'):
        built=plan(visual_asset_id=asset);built['aircraft']['cruise_speed_mps']=target
        selected=vehicle_flight_models.for_plan(built)
        logger=RunLogger(ROOT/'data/workspace','vehicle_operating_speed',
            {'model':selected.reference(),'command_speed_mps':target,'command_speed_kt':args.knots})
        runtime=manual_for_plan(0,built);rows=[]
        try:
            for _ in range(450):runtime.step(.13,steps=25)
            initial=runtime.step(steps=0)
            for i in range(2000):
                state=runtime.step(1,wing=True,steps=25)
                if i%5==0:
                    obs=runtime.actuator_observation()
                    row={'time_s':state[0],'speed_mps':math.hypot(*state[4:6]),
                        'command_speed_mps':obs['commanded_speed_mps'],
                        'height_error_m':initial[3]-state[3],'state':state,'actuator_observation':obs}
                    rows.append(row);logger.log('observation','operator cruise demand',data=row)
            tail=rows[-40:]
            report={'asset':asset,'command_speed_mps':target,'last_speed_mps':rows[-1]['speed_mps'],
                'last_20s_max_speed_error_mps':max(abs(r['speed_mps']-target) for r in tail),
                'max_height_error_m':max(abs(r['height_error_m']) for r in rows),
                'last_height_error_m':rows[-1]['height_error_m'],
                'last_tilt_deg':rows[-1]['state'][10],
                'speed_tracking_within_0_25_mps':all(abs(r['speed_mps']-target)<=.25 for r in tail)}
            (logger.run_dir/'result.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
            logger.finish('passed' if report['speed_tracking_within_0_25_mps'] else 'failed','' if report['speed_tracking_within_0_25_mps'] else 'Operator speed tracking error exceeds 0.25 m/s')
            all_passed &= report['speed_tracking_within_0_25_mps']
            print(str(logger.run_dir),json.dumps(report),flush=True)
        except BaseException as exc:logger.finish('failed',str(exc));raise
        finally:runtime.close()
    return 0 if all_passed else 1


if __name__=='__main__':raise SystemExit(main())
