"""Application selection of a local inference interpreter, never a network API."""
from functools import lru_cache
from pathlib import Path
import shutil
import subprocess
import sys
from communication.prediction_process import PredictionProcess


def prediction_python(configured=''):
    """The interpreter that has torch, None without one."""
    try:return _find_python(configured)
    except TimeoutError:return None  # not an answer that is kept: a busy moment must not cost the prediction for good


@lru_cache(maxsize=8)
def _find_python(configured):
    # Deployment may name its own runtime; never copy another environment's libs.
    candidates=[configured] if configured else [sys.executable,shutil.which('python')]
    unanswered=False
    for candidate in dict.fromkeys(x for x in candidates if x):
        try:
            checked=subprocess.run([candidate,'-c',"import importlib.util,sys;sys.exit(0 if importlib.util.find_spec('torch') and importlib.util.find_spec('numpy') else 1)"],
                timeout=3,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            if checked.returncode==0:return candidate
        except OSError:pass
        except subprocess.TimeoutExpired:unanswered=True
    if unanswered:raise TimeoutError('no interpreter answered in time')
    return None


class PrismProcessModel:
    def __init__(self,package_dir,*,python,root):
        self.worker=PredictionProcess([python,'-u','-m','intelligence.prediction.uam.prism_worker','--package',str(Path(package_dir).resolve())],cwd=root,timeout=30,start_timeout=300)
    def predict_batch(self,samples):
        return self.worker.request({'schema_version':1,'samples':[
            {'x':sample['x'].tolist(),'agent_mask':sample['agent_mask'].tolist()} for sample in samples]})
    def close(self):self.worker.close()
