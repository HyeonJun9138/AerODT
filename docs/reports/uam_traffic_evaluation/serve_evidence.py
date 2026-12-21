"""Read-only Cesium replay of measured study snapshots on a loopback port."""
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse,parse_qs
import json

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'
FROZEN=json.loads((OUT/'inputs/frozen.json').read_text(encoding='utf-8'))
CACHE={}

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def send(self,data,kind):
        self.send_response(200);self.send_header('Content-Type',kind);self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','no-store');self.end_headers();self.wfile.write(data)
    def do_GET(self):
        url=urlparse(self.path)
        if url.path=='/':return self.send((Path(__file__).parent/'evidence_viewer.html').read_bytes(),'text/html; charset=utf-8')
        if url.path=='/catalog':
            names=sorted(p.stem for p in (OUT/'native').glob('*.json'))
            return self.send(json.dumps({'cases':names}).encode(),'application/json')
        if url.path=='/evidence':
            name=parse_qs(url.query).get('case',[''])[0]
            if name not in {p.stem for p in (OUT/'native').glob('*.json')}:return self.send_error(404)
            if name not in CACHE:
                result=json.loads((OUT/'native'/f'{name}.json').read_text(encoding='utf-8'))
                run=ROOT/'data/workspace/logs/runs'/result['run_id'];frames=[]
                for line in (run/'events.jsonl').open(encoding='utf-8'):
                    d=json.loads(line)
                    if d['event']=='observation':frames.append(d['data'])
                ids={'VP001','VP002'} if result['region']=='seoul' else {'VP024','VP021'}
                CACHE[name]=json.dumps({'result':result,'frames':frames,'ports':[p for p in FROZEN['ports'] if p['id'] in ids]},ensure_ascii=False).encode()
            return self.send(CACHE[name],'application/json')
        self.send_error(404)

if __name__=='__main__':
    print('EVIDENCE_URL=http://127.0.0.1:18789/',flush=True)
    ThreadingHTTPServer(('127.0.0.1',18789),Handler).serve_forever()
