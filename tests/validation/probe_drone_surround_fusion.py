"""Compare the receiver with a camera at the rig centre on an isolated optical target."""

import argparse
import json
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from intelligence.training.drone_urban.campus_capture import RIG
from data.python.aerodt.data.run_logger import RunLogger
from user_application.apps.drone_urban_training.campus import capture_origin


PROBE = """async rig => {
  const [T,{UrbanCamera},{DroneSurroundView}]=await Promise.all([import('three'),
    import('/visualization/drone_urban_world.js'),import('/visualization/drone_surround_view.js')]);
  const scene=new T.Scene();scene.background=new T.Color(0xb7c5ce);
  const board=document.createElement('canvas');board.width=board.height=512;
  const ink=board.getContext('2d');ink.fillStyle='#858c88';ink.fillRect(0,0,512,512);
  let noise=42;
  for(let i=0;i<1800;i++){
    noise=(Math.imul(noise,1664525)+1013904223)>>>0;
    const x=noise&511,y=(noise>>>10)&511;
    ink.fillStyle=['#f2eee1','#272a29','#76614f','#a3a4a0'][i%4];
    ink.fillRect(x,y,3+(i%31),2+(i%13));
  }
  const texture=new T.CanvasTexture(board);texture.colorSpace=T.SRGBColorSpace;
  texture.wrapS=texture.wrapT=T.RepeatWrapping;texture.repeat.set(3,3);
  function box(x,y,z,width,height,depth,color,pattern){
    const mesh=new T.Mesh(new T.BoxGeometry(width,height,depth),
      new T.MeshBasicMaterial({color,map:pattern?texture:null}));
    mesh.position.set(x,y,z);scene.add(mesh);return mesh;
  }
  box(0,-.03,0,25,.06,25,0xe8e1d8,true);
  box(1.7,1.7,-4.4,8,3.4,.15,0xffffff,true).rotation.y=-.25;
  box(1.05,.75,-1.25,1.2,1.5,.32,0x8eaea1,true).rotation.y=.34;
  box(.42,1.0,-1,.12,2,.14,0x4b4136,false);
  const zero=structuredClone(rig);zero.mounts.forEach(m=>m.offset_frd_m=[0,0,0]);
  const state={altitude_m:1.45,north_m:0,east_m:0,heading_deg:0,pitch_deg:6,roll_deg:-9};
  const sensor=new UrbanCamera({scene},rig,rig.width_px,0);
  async function capture(mounts){
    sensor.mounts=mounts;
    for(let i=0;i<4;i++)sensor.lens(i,state,i);
    return createImageBitmap(await new Promise(done=>sensor.renderer.domElement.toBlob(done,'image/png')));
  }
  const raw=await capture(rig.mounts),reference=await capture(zero.mounts);
  const canvas=document.createElement('canvas');canvas.style.cssText='position:fixed;inset:0;width:540px;height:360px';
  document.body.append(canvas);
  const view=new DroneSurroundView(canvas,()=>{});view.setActive(true);
  const gl=view.renderer.getContext();
  function read(calibration,img,enabled){
    view.update({...state,height_m:state.altitude_m,rig:calibration},img);
    if(enabled===false)view.projection.shortBaseline=false;
    view.draw();
    const target=new Uint8Array(canvas.width*canvas.height*4);
    gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,target);
    return target;
  }
  function error(a,b){
    let total=0;
    for(let k=0;k<a.length;k+=4)for(let c=0;c<3;c++)total+=Math.abs(a[k+c]-b[k+c]);
    return total/(a.length*.75);
  }
  const result={};
  for(const mode of ['top','orbit','panorama']){
    view.setMode(mode);view.setLook(39,-17,67);
    const target=read(zero,reference),corrected=read(rig,raw),previous=read(rig,raw,false);
    result[mode]={weighted:error(previous,target),aligned:error(corrected,target)};
  }
  raw.close();reference.close();view.dispose();sensor.dispose();
  return result;
}"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", help="Existing local AI Labs origin")
    args = parser.parse_args()
    rig = json.loads(RIG.read_bytes())["models"]["camera"]["reality_cameras"]
    rig.update(width_px=1024, height_px=1024)
    run = RunLogger(ROOT / "data/workspace", "drone_surround_fusion", {"lens_px": 1024})
    try:
        with capture_origin(args.base_url) as base, sync_playwright() as pw:
            browser = pw.chromium.launch(channel="msedge", args=["--enable-webgl", "--ignore-gpu-blocklist"])
            page = browser.new_page(device_scale_factor=1)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(base + "/static/domains/drone/reality_view/receiver.html", wait_until="domcontentloaded")
            scores = page.evaluate(PROBE, rig)
            browser.close()
        (run.run_dir / "scores.json").write_text(json.dumps(scores, indent=2), encoding="utf8")
        if errors or any(m["weighted"] <= m["aligned"] for m in scores.values()):
            raise AssertionError({"rgb_error": scores, "browser_errors": errors})
        run.finish("completed")
        print(run.run_dir)
    except BaseException as exc:
        run.finish("failed", str(exc))
        raise


if __name__ == "__main__":
    main()
