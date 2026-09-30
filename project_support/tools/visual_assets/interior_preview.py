"""Read-only, loopback cockpit renderer QA; never contacts the simulation API."""
import argparse
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parents[3]


def application():
    app = FastAPI()
    app.mount('/app', StaticFiles(directory=ROOT/'user_application/web'))
    app.mount('/visualization', StaticFiles(directory=ROOT/'digital_twin/visualization/web'))
    app.mount('/library', StaticFiles(directory=ROOT/'digital_twin/model_library/visual_assets'))

    @app.get('/')
    def preview():
        return FileResponse(Path(__file__).parent/'preview/interior_detail_check.html',headers={'Cache-Control':'no-store'})

    return app


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port',type=int,default=8915)
    args = parser.parse_args()
    uvicorn.run(application(),host='127.0.0.1',port=args.port,access_log=False)
