"""Read effective parameters from the freshly built selected-model executable."""
import json
from pathlib import Path
import subprocess
import sys
root = Path(__file__).resolve().parents[1]
executable = root / "bin" / ("aerodt_front_tilt_spec.exe" if sys.platform == "win32" else "aerodt_front_tilt_spec")
model = json.loads(subprocess.check_output([str(executable)], text=True))
destination = root / "specifications/effective_model.json"
destination.parent.mkdir(exist_ok=True)
destination.write_text(json.dumps(model, indent=2) + "\n", encoding="utf-8")
print(destination)
