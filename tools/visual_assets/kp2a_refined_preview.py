"""Loopback-only Cesium inspection for the KP-2A refined visual; no simulator."""
import argparse
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parents[2]
app = FastAPI()
app.mount("/library", StaticFiles(directory=ROOT / "models/visual_assets"))
app.mount("/visualization", StaticFiles(directory=ROOT / "visualization/web"))


@app.get("/")
def preview():
    return FileResponse(Path(__file__).parent / "preview/kp2a_refined_check.html",
                        headers={"Cache-Control": "no-store"})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8920)
    args = parser.parse_args()
    uvicorn.run(app, host="127.0.0.1", port=args.port, access_log=False)
