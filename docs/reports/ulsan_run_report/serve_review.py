"""Loopback-only, read-only Cesium display of frozen Ulsan observations."""
from pathlib import Path
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
import json
ROOT=Path(__file__).resolve().parents[3];OUT=ROOT/'data/workspace/documents/20261008_ulsan_run_report'
def read(n):return json.loads((OUT/n).read_text(encoding='utf-8'))
s=read('summary.json');r=read('replay_data.json');routes=read('routes_observed.json');ports=read('environment.json')['ports'];raw=read('inputs/pilot_status.json')['aircraft']
def convert(a):return {'aircraft_id':a['aircraft_id'],'flight_id':a['flight_id'],'phase':a['phase'],'lat':a['latitude_deg'],'lon':a['longitude_deg'],'alt':a['altitude_m']}
peak=max(r['frames'],key=lambda f:sum(a['phase'] in ('climb','cruise','descent','hold','landing') for a in f['states']))
mini=min(r['frames'],key=lambda f:abs(f['time_s']-s['source_minimum_pair']['minimum_3d']['time_s']))
frames=[dict(peak,title='대표 혼잡 시점'),dict(mini,title='최소 거리 부근'),{'time_s':s['end_s'],'states':[convert(a) for a in raw],'title':'일시정지 상태'}]
for f in frames:
    f['routes']={}
    for a in f['states']:
        pts=[p for p in routes.get(a['flight_id'],[]) if p[0]<=f['time_s'] and p[4] in ('climb','cruise','descent','hold','landing')]
        f['routes'][a['aircraft_id']]=pts[::max(1,len(pts)//160)]
payload=json.dumps({'summary':s,'ports':ports,'frames':frames},ensure_ascii=False).encode()
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        if self.path=='/':data=Path(__file__).with_name('review.html').read_bytes();kind='text/html; charset=utf-8'
        elif self.path=='/data':data=payload;kind='application/json'
        else:return self.send_error(404)
        self.send_response(200);self.send_header('Content-Type',kind);self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
if __name__=='__main__':
    print('http://127.0.0.1:18839/',flush=True)
    ThreadingHTTPServer(('127.0.0.1',18839),Handler).serve_forever()
