"""Run the fixed native response matrix and derive acceptance from original logs."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
from project_support.tools.evaluate_vehicle_probe import evaluate


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--executable',type=Path,required=True)
    p.add_argument('--model',choices=['front_tiltrotor','front_tiltrotor_operational','conventional1600'],default='front_tiltrotor')
    args=p.parse_args();exe=args.executable.resolve()
    cases=['altitude','velocity_x','velocity_y','yaw','north_negative','east_negative','yaw_negative',
           'transition','partial_transition','abrupt_reverse']
    if args.model=='conventional1600':cases.remove('partial_transition')
    if args.model=='front_tiltrotor_operational':cases.append('cruise_turn')
    logger=RunLogger(ROOT/'data/workspace',args.model+'_validation',
        {'executable_sha256':hashlib.sha256(exe.read_bytes()).hexdigest(),'cases':cases})
    def run(case):
        result=subprocess.run([str(exe),'--response',args.model,case],cwd=ROOT,capture_output=True,text=True)
        found=re.search(r'(?:RESPONSE_RECORDED|FAILED_RUN)=(.*)',result.stdout+result.stderr)
        return case,result,ROOT/found[1].strip() if found else None
    reports=[]
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            for case,process,run_dir in pool.map(run,cases):
                if run_dir is None:raise RuntimeError(process.stderr or process.stdout)
                report=evaluate(run_dir,plots=True)
                reports.append({'run':str(run_dir.relative_to(ROOT)),**report})
                logger.log('response',case,data=reports[-1]);print(case,report['pass'],run_dir.name,flush=True)
        scan_run=None
        if args.model=='front_tiltrotor':
            scan=subprocess.run([str(exe),'--scan','front_tiltrotor'],cwd=ROOT,capture_output=True,text=True,check=True)
            scan_run=re.search(r'RUN=(.*)',scan.stdout)[1].strip()
        result={'responses':reports,'equilibrium_run':scan_run,'pass':all(x['pass'] for x in reports)}
        (logger.run_dir/'acceptance.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
        logger.finish('passed' if result['pass'] else 'failed')
        print('VALIDATION_RUN='+str(logger.run_dir),flush=True)
        return 0 if result['pass'] else 1
    except Exception as exc:
        logger.finish('failed',str(exc));raise


if __name__=='__main__':raise SystemExit(main())
