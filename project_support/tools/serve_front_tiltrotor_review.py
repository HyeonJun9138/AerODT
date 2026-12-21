"""Local read-only replay viewer, with bounded image/video export into its selected run."""
import argparse
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--run',type=Path,required=True);p.add_argument('--port',type=int,default=18771)
    args=p.parse_args();run=args.run.resolve();frames=[]
    if not run.is_relative_to(ROOT/'data/workspace/logs/runs'):raise ValueError('Select a Data run directory')
    for line in (run/'events.jsonl').open(encoding='utf-8'):
        row=json.loads(line)
        if row['event']!='observation':continue
        observation=row.get('data',{})
        if observation.get('actuators'):frames.append(observation)
        elif observation.get('state') and observation.get('sample',{}).get('actuator_observation'):
            frames.append({'state':observation['state'],'actuators':observation['sample']['actuator_observation']})
    if not frames:raise ValueError('Run has no individual actuator observations')
    metadata=json.loads((run/'manifest.json').read_text(encoding='utf-8'))['metadata']
    if metadata.get('flight'):
        metadata=dict(metadata,from_port=metadata['flight']['origin'],to_port=metadata['flight']['destination'])
    payload=json.dumps({'run_id':run.name,'frames':frames,'mission':metadata}).encode()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args):pass
        def send(self,body,kind='application/json'):
            self.send_response(200);self.send_header('Content-Type',kind);self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
        def do_GET(self):
            route=self.path.split('?')[0]
            if route=='/review.json':return self.send(payload)
            bases={'/visualization/':ROOT/'digital_twin/visualization/web','/kp2a/':ROOT/'digital_twin/model_library/visual_assets/aircraft/civilian/kp2a',
                   '/airtaxi/':ROOT/'digital_twin/model_library/visual_assets/aircraft/civilian/projectairsim_airtaxi',
                   '/':ROOT/'user_application/web/domains/uam/analysis'}
            for prefix,base in bases.items():
                if route.startswith(prefix):
                    suffix=route[len(prefix):] or 'front_tiltrotor_review.html';file=(base/suffix).resolve()
                    if file.is_relative_to(base) and file.is_file():return self.send(file.read_bytes(),mimetypes.guess_type(file.name)[0] or 'application/octet-stream')
                    break
            self.send_error(404)
        def do_POST(self):
            name=self.path.removeprefix('/artifact/')
            if self.path!='/artifact/'+name or name not in ('hover.png','middle.png','cruise.png','flight.webm'):return self.send_error(404)
            size=int(self.headers.get('Content-Length','0'))
            if not 0<size<300*1024*1024:return self.send_error(413)
            body=self.rfile.read(size)
            magic=b'\x89PNG' if name.endswith('.png') else b'\x1aE\xdf\xa3'
            if not body.startswith(magic):return self.send_error(400)
            (run/name).write_bytes(body);self.send(b'{"saved":true}')
    print(f'REVIEW_URL=http://127.0.0.1:{args.port}/',flush=True)
    ThreadingHTTPServer(('127.0.0.1',args.port),Handler).serve_forever()


if __name__=='__main__':main()
