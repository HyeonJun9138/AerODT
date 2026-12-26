"""The console of the Physical UAM server for the tour: `python -m server.physical_uam` with its answers written down.

    python physical_host.py FOLDER_FOR_THE_ANSWERS ARGUMENTS OF THE CONSOLE ...
"""
from pathlib import Path
import json
import os
import runpy
import sys

sys.path.append(str(Path(__file__).resolve().parent))
import answers  # noqa: E402
import planted  # noqa: E402

import uvicorn  # noqa: E402

folder = sys.argv.pop(1)
pages = planted.plant([name for name in json.loads(os.environ.get('TOUR_PLANTS', '[]')) if getattr(planted.PLANTS[name], 'path', '') == planted.CONSOLE])
run = uvicorn.run
uvicorn.run = lambda app, **options: run(answers.Recorder(planted.other_pages(app, pages), folder, 'console'), **options)
runpy.run_module('server.physical_uam', run_name='__main__', alter_sys=True)
