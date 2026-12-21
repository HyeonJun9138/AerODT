"""Propagate source roots to child Python processes spawned by integration tests."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ["PYTHONPATH"] = os.pathsep.join(filter(None, (str(ROOT), str(ROOT / "platform"), os.getenv("PYTHONPATH"))))
