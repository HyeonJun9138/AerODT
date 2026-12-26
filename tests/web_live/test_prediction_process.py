import subprocess
import sys
import time
import pytest
from communication.prediction_process import PredictionProcess, WorkerStarting
from server.web_dashboard.domains.uam.prediction import risk_model_setup

def test_json_worker_is_lazy_reused_and_closed_without_shell(tmp_path):
    code='import sys,json\nfor line in sys.stdin:\n print(json.dumps({"result":json.loads(line)}),flush=True)'
    worker=PredictionProcess([sys.executable,'-u','-c',code],cwd=tmp_path,timeout=60)  # the start of Python included
    assert worker.process is None
    assert worker.request({'x':[1,2]})=={'x':[1,2]}
    pid=worker.process.pid
    assert worker.request({'x':[3]})=={'x':[3]}
    assert worker.process.pid==pid
    worker.close();assert worker.process is None

def test_worker_timeout_is_bounded_and_reaps_only_its_child(tmp_path):
    worker=PredictionProcess([sys.executable,'-u','-c','import time;time.sleep(5)'],cwd=tmp_path,timeout=.1)
    with pytest.raises(RuntimeError):worker.request({'x':1})
    assert worker.process is None

def test_large_request_cannot_block_before_response_deadline(tmp_path):
    worker=PredictionProcess([sys.executable,'-u','-c','import time;time.sleep(5)'],cwd=tmp_path,timeout=.1)
    with pytest.raises(RuntimeError):worker.request({'x':'a'*200000})
    assert worker.process is None

def test_a_worker_that_starts_slowly_is_not_ended_and_answers_the_later_request(tmp_path):
    code='import sys,json,time\ntime.sleep(1.5)\nfor line in sys.stdin:\n print(json.dumps({"result":json.loads(line)}),flush=True)'
    worker=PredictionProcess([sys.executable,'-u','-c',code],cwd=tmp_path,timeout=.2,start_timeout=60)
    with pytest.raises(WorkerStarting):worker.request({'x':1})
    pid=worker.process.pid
    end=time.monotonic()+60
    while time.monotonic()<end:
        try:answer=worker.request({'x':2});break
        except WorkerStarting:pass
    assert answer=={'x':2} and worker.process.pid==pid,'the answer to the first request went to nobody'
    worker.close()

def test_a_worker_that_never_starts_is_given_up(tmp_path):
    worker=PredictionProcess([sys.executable,'-u','-c','import time;time.sleep(60)'],cwd=tmp_path,timeout=.05,start_timeout=.3)
    end=time.monotonic()+30
    with pytest.raises(RuntimeError):
        while time.monotonic()<end:
            try:worker.request({'x':1})
            except WorkerStarting:pass
    assert worker.process is None

def test_an_interpreter_that_is_late_is_asked_again_and_one_that_says_no_is_not(monkeypatch):
    asked=[];answers=[subprocess.TimeoutExpired('python',3),0]
    def run(command,**options):
        asked.append(command[0]);answer=answers.pop(0)
        if isinstance(answer,Exception):raise answer
        return subprocess.CompletedProcess(command,answer)
    monkeypatch.setattr(risk_model_setup.subprocess,'run',run)
    risk_model_setup._find_python.cache_clear()
    try:
        assert risk_model_setup.prediction_python('late') is None
        assert risk_model_setup.prediction_python('late')=='late'==risk_model_setup.prediction_python('late')
        answers.append(1)
        assert risk_model_setup.prediction_python('without') is None and risk_model_setup.prediction_python('without') is None
        assert asked==['late','late','without']
    finally:risk_model_setup._find_python.cache_clear()
