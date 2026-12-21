"""Run relevant contract and native mission checks with immutable evidence."""
from pathlib import Path
import json
import os
import subprocess
import sys
import xml.etree.ElementTree as ET

ROOT=Path(__file__).resolve().parents[2];sys.path.insert(0,str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
OUT=ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'

def main():
    logger=RunLogger(ROOT/'data/workspace','uam_traffic_function_verification',{})
    env=dict(os.environ,PYTHONUTF8='1',AERODT_UAM_PILOT_LIBRARY=str(ROOT/'project_support/build/aerodt/windows-release/bin/vehicle_models/aerodt_uam_pilot_conventional1600.dll'))
    groups={
        'procedures':[
            'project_support/tests/web_live/test_pilot_message_contracts.py',
            'project_support/tests/web_live/test_vertiport_resource_reporting.py',
            'project_support/tests/web_live/test_psu_sequencing.py',
            'project_support/tests/web_live/test_psu_active_clearances.py',
            'project_support/tests/web_live/test_fato_assignment.py',
            'project_support/tests/web_live/test_fato_admission_capacity.py',
            'project_support/tests/web_live/test_entry_meter_per_fato.py',
            'project_support/tests/web_live/test_scenario_engine.py',
            'project_support/tests/web_live/test_fast_entry_eta.py'],
        'native_missions':[
            'project_support/tests/validation/test_final_arrival_authority_native.py',
            'project_support/tests/validation/test_short_corner_native.py',
            'project_support/tests/web_live/test_fato_native_capacity.py',
            'project_support/tests/web_live/test_multi_fato_native.py']}
    reports=[]
    for name, files in groups.items():
        xml=logger.run_dir/f'{name}.xml'
        cmd=[sys.executable,'-X','utf8','-m','pytest',*files,'-q','-p','no:cacheprovider',f'--junitxml={xml}']
        print('CHECK_START',name,flush=True)
        result=subprocess.run(cmd,cwd=ROOT,env=env,capture_output=True,text=True,encoding='utf-8',errors='replace')
        (logger.run_dir/f'{name}.txt').write_text(result.stdout+'\n'+result.stderr,encoding='utf-8')
        report={'name':name,'command':cmd,'returncode':result.returncode,'cases':[]}
        if xml.exists():
            for c in ET.parse(xml).getroot().iter('testcase'):
                status='failed' if c.find('failure') is not None or c.find('error') is not None else 'skipped' if c.find('skipped') is not None else 'passed'
                report['cases'].append({'class':c.get('classname'),'name':c.get('name'),'seconds':float(c.get('time','0')),'status':status})
        reports.append(report);logger.log('suite_result',name,data=report)
        print('CHECK_END',name,result.returncode,len(report['cases']),flush=True)
    data={'run_id':logger.run_id,'suites':reports}
    (OUT/'function_checks.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
    logger.finish('completed')
    print('CHECKS_RUN',logger.run_id,flush=True)

if __name__=='__main__':main()
