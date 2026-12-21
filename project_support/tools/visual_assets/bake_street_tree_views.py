"""Render calibrated foliage views from the original textured Poly Haven tree mesh."""
import argparse
import base64
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread
from urllib.parse import unquote, urlsplit

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[3]
PAGE = """<!doctype html><script type="importmap">{"imports":{"three":"/three/build/three.module.js",
"three/addons/":"/three/examples/jsm/"}}</script>"""
SCENE = """async ()=>{
 const T=await import('three'),{GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
 const tree=(await new GLTFLoader().loadAsync('/asset/source.gltf')).scene;
 const box=new T.Box3().setFromObject(tree), c=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3());
 const span=size.length()*1.03, scene=new T.Scene();scene.add(tree);
 scene.add(new T.HemisphereLight(0xfff8e9,0xa5baa0,2.0));
 const sun=new T.DirectionalLight(0xffebca,2.35);sun.position.set(-5,8,3);scene.add(sun);
 const renderer=new T.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true,premultipliedAlpha:false});
 renderer.setClearColor(0x000000,0);renderer.setSize(512,512,false);
 const camera=new T.OrthographicCamera(-span/2,span/2,span/2,-span/2,.1,40);
 const look=new T.Vector3();
 window.renderTree=([az,el])=>{
   look.set(Math.sin(az)*Math.cos(el),Math.sin(el),Math.cos(az)*Math.cos(el));
   camera.position.copy(c).addScaledVector(look,15);camera.lookAt(c);renderer.render(scene,camera);
   return renderer.domElement.toDataURL('image/png').split(',')[1];
 };
 return {height_m:size.y,span_m:span,azimuths:8,elevations_deg:[-18,6,31,57,82]};
}"""


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("source",type=Path)
    parser.add_argument("output",type=Path)
    args=parser.parse_args()
    roots={"/three/":ROOT/"project_support/environment/visual_assets/node_modules/three","/asset/":args.source}
    class Files(BaseHTTPRequestHandler):
        def do_GET(self):
            name=unquote(urlsplit(self.path).path)
            if name=="/":
                content,kind=PAGE.encode(),"text/html"
            else:
                for prefix,root in roots.items():
                    if name.startswith(prefix):
                        path=(root/name[len(prefix):]).resolve()
                        if path.is_relative_to(root.resolve()) and path.is_file():
                            content=path.read_bytes()
                            kind="text/javascript" if path.suffix==".js" else "application/octet-stream"
                            break
                else:
                    self.send_error(404);return
            self.send_response(200);self.send_header("Content-Type",kind)
            self.send_header("Content-Length",str(len(content)));self.end_headers();self.wfile.write(content)
        def log_message(self,*args):
            pass
    import math
    with ThreadingHTTPServer(("127.0.0.1",0),Files) as server:
        Thread(target=server.serve_forever,daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser=pw.chromium.launch(channel="msedge",args=["--enable-webgl","--ignore-gpu-blocklist"])
                page=browser.new_page();page.goto(f"http://127.0.0.1:{server.server_port}")
                meta=page.evaluate(SCENE)
                atlas=Image.new("RGBA",(8*512,len(meta["elevations_deg"])*512))
                for y,el in enumerate(meta["elevations_deg"]):
                    for x in range(8):
                        encoded=page.evaluate("p=>window.renderTree(p)",[x*math.pi/4,math.radians(el)])
                        atlas.paste(Image.open(BytesIO(base64.b64decode(encoded))),(x*512,y*512))
                args.output.mkdir(exist_ok=True,parents=True)
                atlas.save(args.output/"tree_views.webp",quality=88,method=5)
                (args.output/"tree_views.json").write_text(json.dumps(meta,indent=2),encoding="utf8")
                print(meta)
                browser.close()
        finally:
            server.shutdown()

if __name__=="__main__":
    main()
