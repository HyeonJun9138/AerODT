"""Read-only loopback smoke page reusing the repository's actual Cesium renderer."""
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote,urlsplit
ROOT=Path(__file__).resolve().parents[2]
class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if urlsplit(self.path).path=='/':
            source=(ROOT/'project_support/report_environment_work/render_ports.html').read_text(encoding='utf-8')
            source=source.replace('window.ready=true;', '''
await window.renderPort('VP001');
const status=document.createElement('div');status.setAttribute('role','status');
status.style.cssText='position:absolute;left:20px;top:20px;padding:12px;background:#fff;color:#111;font:14px sans-serif;z-index:100';
document.body.append(status);
setInterval(()=>{const e=window.modelEvidence();status.textContent='AeroDT Cesium render VP001 models '+e.models+'/'+e.facilities+' failed '+e.failed;},500);
window.ready=true;''')
            data=source.encode('utf-8');self.send_response(200);self.send_header('Content-Type','text/html; charset=utf-8');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data);return
        super().do_GET()
    def translate_path(self,path):
        route=unquote(urlsplit(path).path)
        roots={'/viz/':ROOT/'digital_twin/visualization/web','/visual-assets/':ROOT/'digital_twin/model_library/visual_assets','/report/':ROOT/'data/workspace/documents/20261007_operating_environment'}
        prefix=next((k for k in roots if route.startswith(k)),None)
        if prefix is None:return str(ROOT/'nonexistent')
        dest=(roots[prefix]/route[len(prefix):]).resolve()
        return str(dest) if dest.is_relative_to(roots[prefix].resolve()) else str(ROOT/'nonexistent')
    def log_message(self,*args):pass
ThreadingHTTPServer(('127.0.0.1',8919),Handler).serve_forever()
