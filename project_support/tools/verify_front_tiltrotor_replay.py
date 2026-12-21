"""Rebuild verification: compare every native tick with an accepted response suite."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[2];sys.path.insert(0,str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger


def tick_digest(run):
    digest=hashlib.sha256();count=0
    for line in (run/'events.jsonl').open(encoding='utf-8'):
        event=json.loads(line)
        if event['event']=='tick':digest.update(event['message'].encode());count+=1
    if count==0:raise ValueError('Reference has no native ticks')
    return count,digest.hexdigest()


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--executable',type=Path,required=True)
    p.add_argument('--suite',type=Path,required=True);args=p.parse_args();exe=args.executable.resolve()
    suite=json.loads((args.suite/'acceptance.json').read_text())
    logger=RunLogger(ROOT/'data/workspace','front_tiltrotor_replay_parity',
        {'executable_sha256':hashlib.sha256(exe.read_bytes()).hexdigest(),'reference_suite':args.suite.name})
    def compare(reference):
        result=subprocess.run([str(exe),'--response','front_tiltrotor',reference['scenario']],cwd=ROOT,capture_output=True,text=True,check=True)
        run=ROOT/re.search(r'RESPONSE_RECORDED=(.*)',result.stdout)[1].strip()
        before=tick_digest(ROOT/reference['run']);after=tick_digest(run)
        return {'case':reference['scenario'],'reference':reference['run'],'replay':str(run.relative_to(ROOT)),
            'ticks':after[0],'reference_sha256':before[1],'replay_sha256':after[1],'identical':before==after}
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(compare,suite['responses']))
        report={'cases':results,'pass':all(r['identical'] for r in results)}
        for r in results:logger.log('comparison',r['case'],data=r)
        (logger.run_dir/'acceptance.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
        logger.finish('passed' if report['pass'] else 'failed');print('REPLAY_RUN='+str(logger.run_dir));print(json.dumps(report))
        return 0 if report['pass'] else 1
    except Exception as exc:logger.finish('failed',str(exc));raise


if __name__=='__main__':raise SystemExit(main())
