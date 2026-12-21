"""Repeatable OpsSim/VDT presentation measurements against an isolated loopback fixture.

Run from the repository root with an Edge-capable Playwright Python. No live
flight requests. Results are kept in data/workspace/logs/runs/<run-id>.
"""
import argparse
import bisect
import collections
import hashlib
import json
import math
from pathlib import Path
import platform
import re
import statistics
import subprocess
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[3]
VISITS = ('first', 'repeat')
READY = """() => document.body.dataset.workspaceMode==='operations'
 && document.querySelector('#app-topbar')?.offsetWidth
 && !document.querySelector('#operations-loading[open]') && !document.querySelector('#loading')?.offsetWidth
 && !!window.aerodtDiagnostics?.globe?.viewer"""
TASK_DIRECTORY = '/?diagnostics=1#/uam'
DAY_TASK = '#home[open] button[data-task="uam/design_analysis/operations/multi"]'
START = TASK_DIRECTORY+'/design_analysis'


def distribution(values):
    ordered = sorted(values)
    n = len(ordered)
    if not n or not all(math.isfinite(v) and v >= 0 for v in ordered):
        raise ValueError('No valid samples')
    return dict(n=n, **{name: round(ordered[math.ceil(p*n)-1], 2)
                        for name, p in [('median', .5), ('p95', .95), ('p99', .99), ('max', 1)]})


def frame_stats(times):
    if len(times) < 2:
        return None
    intervals = [y - x for x, y in zip(times, times[1:])]
    return dict(**distribution(intervals), hz=round(len(intervals)*1000/sum(intervals), 2),
                gt50=sum(dt > 50 for dt in intervals), gt100=sum(dt > 100 for dt in intervals))


def require_coverage(marks, frames, cpu_ms):
    """Reject an early profiler stop even if the idle section has plenty of samples."""
    start, move, end, stop = [marks[k] for k in ('profile_start', 'move_start', 'move_end', 'profile_end')]
    if (move-start < 2000 or end-move < 8500 or stop-end < 5000 or cpu_ms < stop-marks.get('capture_start', start)-50 or
            not frames or frames[0] > move or frames[-1] < end or not any(move < t < end for t in frames)):
        raise ValueError('Incomplete motion profile')


def redact_profile(profile):
    for node in profile['nodes']:
        frame = node['callFrame']
        path = urlsplit(frame.get('url', '')).path.split('/')[-1]
        frame['url'] = path if re.fullmatch(r'[\w.-]+\.m?js', path) else ''
    return profile


def summarize_visits(visits, minimum=1):
    groups = collections.defaultdict(list)
    for row in visits:
        key = '/'.join(row[k] for k in ('mode', 'source', 'visit'))
        groups[key].append(row['ms'])
    if not groups or min(map(len, groups.values())) < minimum:
        raise ValueError('Insufficient visits')
    return {k: distribution(v) for k, v in groups.items()}


def entry_surface(visits):
    """Do not equate a dismissed overlay with a full-resolution Seoul map."""
    home, full, both = 0, 0, 0
    for row in visits:
        view = row['view']
        if not all(math.isfinite(view[k]) for k in ('longitude', 'latitude', 'height', 'pixel_width', 'scale')):
            raise ValueError('Incomplete map surface')
        settled = (abs(view['longitude']-126.978) < .02 and abs(view['latitude']-37.5665) < .02
                   and abs(view['height']-120000) < 500)
        native = view['scale'] >= .999 and view['pixel_width'] > 0
        home += settled
        full += native
        both += settled and native
    return dict(count=len(visits), at_home=home, full_scale=full, ready_together=both,
                navigation_to_card=distribution([r['opened'] for r in visits]),
                navigation_to_map=distribution([r['opened'] + r['ms'] for r in visits]))


def validate_pairs(visits, repeat_count):
    expected = [(n,kind) for n in range(repeat_count) for kind in VISITS]
    if [(row['pair'],row['visit']) for row in visits] != expected:
        raise ValueError('Missing, out-of-order or duplicate startup measurements')
    return summarize_visits(visits, repeat_count)


def replay_counts(source, clock):
    if any(b < a for a, b in zip(clock, clock[1:])):
        raise ValueError('Clock moved backwards')
    index = [bisect.bisect_right(source, t)-1 for t in clock]
    changes = sum(a != b for a, b in zip(index, index[1:]))
    span = index[-1]-index[0]
    return dict(frames=len(index), source_intervals=span, changes=changes, skipped=span-changes)


def store(folder, name, payload):
    path = folder / (name+'.json')
    path.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False), encoding='utf8')


def environment(browser, page, recording):
    info = page.evaluate("""() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const debug=gl?.getExtension('WEBGL_debug_renderer_info');
      return {viewport:[innerWidth,innerHeight], screen:[screen.width,screen.height],
        ratio:devicePixelRatio, visibility:document.visibilityState, gpu:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):null};
    }""")
    if platform.system() == 'Windows':
        command = """[Console]::OutputEncoding=[Text.Encoding]::UTF8
        $hw = Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,CurrentRefreshRate
        $cpu = (Get-CimInstance Win32_Processor).Name
        @{display=$hw;cpu=$cpu;power=(powercfg.exe /getactivescheme)} | ConvertTo-Json -Compress"""
        hw = subprocess.check_output(['powershell.exe', '-NoProfile', '-Command', command], encoding='utf8')
        info.update(json.loads(hw))
    def git(*args):
        return subprocess.check_output(['git', '-c', 'core.quotepath=false', *args], cwd=ROOT, encoding='utf8').splitlines()
    return dict(**info, platform=platform.platform(), browser=browser.version, revision=git('rev-parse', 'HEAD')[0],
                recording=recording.name, changes=git('status', '--porcelain'))


def new_page(context):
    page = context.new_page()
    page.set_default_timeout(90000)
    page.route_web_socket('**/*', lambda ws: ws.close())
    page.add_init_script("""window.bench={frames:[],long:[],hidden:[]};
      new PerformanceObserver(records=>{for (const r of records.getEntries())
        bench.long.push([r.startTime,r.duration])}).observe({type:'longtask'});
      document.addEventListener('visibilitychange',()=>bench.hidden.push([performance.now(),document.visibilityState]));
      requestAnimationFrame(function tick(t){bench.frames.push(t);requestAnimationFrame(tick)});
    """)
    return page


def startup(browser, base, output, mode, repeats, recording):
    rows = []
    for n in range(repeats):
        context = browser.new_context(viewport={'width':1280, 'height':720}, locale='ko-KR')
        for kind in VISITS:
            page = new_page(context)
            if n == 0 and kind == 'first':
                env = environment(browser, page, recording)
                env['blank'] = page.evaluate("""() => new Promise(resolve=>{
                  const samples=[];
                  requestAnimationFrame(function tick(t){
                    samples.push(t);
                    if(t-samples[0]<10000)requestAnimationFrame(tick);else resolve(samples)
                  })
                })""")
                env['blank_summary'] = frame_stats(env['blank'])
                store(output, 'environment', env)
                print(mode, env['blank_summary'], flush=True)
            page.goto(base+TASK_DIRECTORY, wait_until='domcontentloaded')
            card = page.locator(DAY_TASK)
            card.wait_for()
            card.evaluate("""el=>el.addEventListener('click',()=>bench.from=performance.now(),{capture:true,once:true})""")
            card.click()
            page.wait_for_function(READY)
            sample = page.evaluate("""() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
                const {from,long,hidden,frames}=bench;
                const {viewer:v,C}=aerodtDiagnostics.globe, p=v.camera.positionCartographic;
                const view={longitude:C.Math.toDegrees(p.longitude),latitude:C.Math.toDegrees(p.latitude),
                    height:p.height,pixel_width:v.scene.drawingBufferWidth,scale:v.resolutionScale};
                resolve({ms:performance.now()-from, opened:from, view, frames:frames.filter(t=>t>=from),
                  long:long.filter(([t,d])=>t+d>=from),hidden,
                  visibility:document.visibilityState, canvas:[...document.querySelectorAll('canvas')].filter(c=>c.offsetWidth>500).length})
            })))""")
            if sample['visibility'] != 'visible' or not sample['canvas'] or sample['hidden']:
                raise ValueError('Startup surface was hidden or unavailable')
            rows.append(dict(mode=mode, visit=kind, pair=n, source='server', task=DAY_TASK, **sample))
            print(mode, n+1, kind, round(sample['ms']), flush=True)
            store(output,'visits', rows)
            if n == 0:
                page.screenshot(path=output/(kind+'.jpg'),quality=86)
            page.close()
        context.close()
    print(validate_pairs(rows, repeats), flush=True)
    store(output,'summary', validate_pairs(rows, repeats))
    store(output,'surfaces',{k: entry_surface([row for row in rows if row['visit']==k]) for k in VISITS})

def check_chain(marks):
    chain = [marks.get(k) for k in ('first_frame','takeoff','climb','cruise','descent','landing','restore')]
    if None in chain or any(a >= b for a,b in zip(chain,chain[1:])):
        raise ValueError('Incomplete phase markers')


def check_follow(legs):
    """Moving the model alone can leave the camera looking at an empty pad."""
    for name in ('takeoff', 'climb', 'cruise', 'descent', 'landing'):
        leg = legs.get(name, {})
        if not leg.get('draws') or leg.get('visible', 0) < .95 * leg['draws']:
            raise ValueError('Aircraft centre left the viewport during '+name)


def check_layers(rows):
    if [r['name'] for r in rows] != ['map','aircraft','facilities','photo','clouds']:
        raise ValueError('Missing or out-of-order presentation layers')
    for i,row in enumerate(rows):
        ready = (row['aircraft'],row['ports'],row['buildings'],row['clouds'])
        if ready != (i >= 1,i >= 2,i >= 3,i >= 4):
            raise ValueError('Unexpected layer flags: '+row['name'])
        if i >= 3 and (not row.get('activePhoto') or not row.get('photoTiles')):
            raise ValueError('Cannot measure photo buildings without visible tiles')


def slow_frames(times, events, gpu=()):
    """Milliseconds of concurrent work. The channels can overlap, never sum them."""
    rows=[]
    for a,b in zip(times,times[1:]):
        if b-a<=50:
            continue
        overlap=collections.Counter()
        for name,t,duration in events:
            dt=min(b,t+duration)-max(a,t)
            if dt>0:
                overlap[name]+=dt
        rows.append(dict(start=round(a,2), gap=round(b-a,2),
                         overlap={k:round(v,2) for k,v in overlap.most_common()},
                         gpu=next((v for t,v in gpu if a<t<=b),None)))
    return rows


def run_pairs(page, session, output, load):
    # Keep only timing channels. Raw traces may include URLs and request headers.
    names={'Layout':'layout','UpdateLayoutTree':'style','Decode Image':'decode','ImageDecodeTask':'decode',
           'Paint':'paint','MinorGC':'gc','MajorGC':'gc','V8.GC_SCAVENGER':'scavenge',
           'CompileCode':'compile','RasterTask':'raster','ops-sync':'sync'}
    records=[]
    finished=[]
    def take(chunk):
        for item in chunk['value']:
            name=names.get(item.get('name'))
            if name and ('dur' in item or name=='sync'):
                records.append([name,item['ts']/1000,item.get('dur',0)/1000])
    session.on('Tracing.dataCollected',take)
    session.on('Tracing.tracingComplete',lambda _:finished.append(True))
    session.send('Tracing.start',{'categories':'devtools.timeline,blink.user_timing,v8','transferMode':'ReportEvents'})
    t=page.evaluate("performance.mark('ops-sync').startTime")
    load()
    for case in ['photo','clouds','ports','motion']:
        for off in [False,True,True,False]:
            row=page.evaluate("x=>bench.pair(x)",case if off else 'reference')
            row.update(pair=case)
            draws=page.evaluate("x=>bench.draws.filter(t=>x.start<=t&&t<=x.end)",row)
            row.update(stats=frame_stats(draws))
            print(case,row['name'],row['stats'],flush=True)
            page.evaluate("row=>bench.pairs.push(row)",row)
        page.screenshot(path=output/(case+'.jpg'),quality=88)
    session.send('Tracing.end')
    for _ in range(150):
        if finished:
            break
        page.wait_for_timeout(100)
    if not finished or not any(e[0]=='sync' for e in records):
        raise ValueError('Trace did not cover route')
    offset=next(e[1] for e in records if e[0]=='sync')-t
    result=page.evaluate("()=>{bench.done=true;return bench;}")
    if result['hidden']:
        raise ValueError('Hidden tab in paired run')
    events=[[k,e-offset,d] for k,e,d in records if k!='sync']+result['work']
    events.extend(['long',a,d] for a,d in result['long'])
    events.extend(['render',a-d,d] for a,d in zip(result['draws'],result['cpu']))
    store(output,'channels',events)
    store(output,'raw',result)
    store(output,'summary',result['pairs'])
    store(output,'slow',slow_frames(result['draws'],events,result['gpu']))


def frame_gaps(draws, cpu, callbacks, threshold=100):
    """Both clocks around each hitch, without assigning a cause or filtering any gap."""
    if not draws or len(cpu) != len(draws) or not callbacks:
        raise ValueError("Missing render observations")
    gaps = []
    for i, (a, b) in enumerate(zip(draws, draws[1:])):
        if b <= a:
            raise ValueError("Invalid render clock")
        if b - a <= threshold:
            continue
        left = max(0, bisect.bisect_right(callbacks, a)-1)
        right = min(len(callbacks), bisect.bisect_left(callbacks, b)+1)
        span = max((callbacks[j]-callbacks[j-1] for j in range(left+1, right)), default=None)
        gaps.append(dict(end_ms=b, gap_ms=b-a, draw_ms=cpu[i+1], previous_draw_ms=cpu[i],
                         callback_gap_ms=span))
    return gaps


def server_listener(connections, port):
    """Attribute this fixture by its listening socket, never by process name."""
    owners = {c.pid for c in connections if c.status == 'LISTEN' and c.laddr.port == port
              and c.laddr.ip == '127.0.0.1' and c.pid}
    if len(owners) != 1:
        raise ValueError("Expected one private dashboard listener")
    return owners.pop()


def server_memory(server):
    # Commit and resident memory are different quantities. Do not add working
    # sets across children (they may share DLLs), or count other Python jobs.
    if not server.is_running():
        raise ValueError("The fixture server was replaced or stopped")
    memory = server.memory_info()
    children = []
    for child in server.children(recursive=True):
        try:
            children.append(child.memory_info().private)
        except Exception as error:
            # An idle converter may have just exited. Other errors make this
            # sample invalid, e.g. lack of permissions is not zero usage.
            import psutil
            if not isinstance(error, psutil.NoSuchProcess):
                raise
    return dict(server_private_bytes=memory.private, server_rss_bytes=memory.rss,
                server_child_private_bytes=sum(children), server_child_count=len(children))


def retention_windows(samples):
    """Same 60–360 s and final five minutes as the flight acceptance check."""
    if not samples or samples[0]['elapsed'] > 5 or samples[-1]['elapsed'] < 1800 or any(
            not (0 < b['elapsed']-a['elapsed'] <= 10) for a,b in zip(samples, samples[1:])):
        raise ValueError('Incomplete sustained run')
    if any(not math.isfinite(s['heap']) or s['heap'] <= 0 for s in samples):
        raise ValueError('Invalid heap readings')
    optional = ('backing_store_bytes', 'embedder_heap_bytes', 'heap_reserved_bytes',
                'adapter_dedicated_bytes', 'browser_dedicated_bytes', 'browser_shared_bytes',
                'server_private_bytes', 'server_rss_bytes', 'server_child_private_bytes', 'server_child_count')
    keys = ['heap', 'tiles', 'facade_bytes']
    keys.extend(k for k in optional if all(isinstance(s.get(k), (int, float))
                                            and math.isfinite(s[k]) and s[k] >= 0 for s in samples))

    def window(start):
        rows = [r for r in samples if start <= r['elapsed'] < start+300]
        return dict(n=len(rows), **{k: statistics.median(r[k] for r in rows) for k in keys})

    first, last = window(60), window(samples[-1]['elapsed']-300)
    result = dict(first=first, last=last, change_pct=round(100*(last['heap']/first['heap']-1), 2))
    # A landing over a busy terminal can hold more resources than climb-out.
    # Compare the same route interval as a second measure, retaining the old
    # endpoint check. Exclude partial fragments and non-monotone lap labels.
    starts = []
    previous = 0
    for row in samples:
        run = row.get('run')
        if not isinstance(run, int) or run not in (previous, previous+1) or run < 1:
            return result
        if run != previous:
            starts.append(row['elapsed'])
            previous = run
    ends = starts[1:]+[samples[-1]['elapsed']]
    if len(starts) > 1 and all(b-a >= 360 for a, b in zip(starts, ends)):
        matched = [window(start+60) for start in starts]
        result.update(matched=matched, matched_change_pct=round(100*(matched[-1]['heap']/matched[0]['heap']-1), 2))
    return result


def stability(browser, base, output, recording, speed, night, gpu=None, server=None):
    """One viewer, three flights, one city sweep. No forced GC or trim."""
    context = browser.new_context(viewport={'width':1280,'height':720}, locale='ko-KR')
    page = new_page(context)
    errors = []
    page.on('pageerror', lambda e: errors.append(type(e).__name__))
    page.goto(base+START+'/operations', wait_until='domcontentloaded')
    page.wait_for_function(READY)
    page.add_style_tag(content='#model-diagnostics,#frame-capture{display:none!important}')
    env = environment(browser, page, recording)
    plan = recording/'plan.json'
    parts = sorted((recording/'states').glob('part-*.jsonl'))
    states = [json.loads(line) for p in parts for line in p.read_text('utf8').splitlines()]
    store(output, 'environment', dict(**env, speed=speed, night=night,
        input_sha256={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in [plan,*parts]}))
    session = context.new_cdp_session(page)
    page.evaluate('bench.captureStart=performance.now()')
    page.evaluate(Path(__file__).with_name('ops_scene_probe.js').read_text('utf8'),
                  dict(plan=json.loads(plan.read_text('utf8')),states=states,pairs=False))
    check_layers(page.evaluate('bench.rows'))
    if night:
        page.evaluate("""()=>{aerodtDiagnostics.globe.setSceneLook(
          {style:'realistic',time:'night',weather:'clear',quality:'medium'},'high')}""")
        page.wait_for_function('aerodtDiagnostics.globe.cityLights?.uniforms?.streetEye?.z > .95')
    samples, laps = [], []
    epoch = page.evaluate('performance.now()')
    for run in range(1,4):
        page.evaluate("""([speed,sweep])=>{
          for (const k of ['draws','cpu','frames','clock','long'])bench[k].length=0;
          for (const k of ['takeoff','climb','cruise','descent','landing','gate_in','restore'])delete bench.marks[k];
          bench.status='flying';
          bench.replay(speed).then(()=>sweep?bench.sweep():null).then(
            ()=>{bench.status='landed'},()=>{bench.status='failed'});
        }""", [speed,run==1])
        last = None
        while True:
            heap = session.send('Runtime.getHeapUsage')
            row = page.evaluate("""()=> {
              const g=aerodtDiagnostics.globe, v=g.viewer, t=g.vworld3d.tileset;
              return {time:performance.now(),utc_ms:Date.now(),status:bench.status,draws:bench.draws.length,
                healthy:v.useDefaultRenderLoop&&!v.scene.context._gl.isContextLost()&&!document.hidden&&!bench.hidden.length,
                tiles:t.statistics.numberOfTilesTotal,selected:t.statistics.selected,
                triangles:t.statistics.numberOfTrianglesSelected,facade_bytes:t.totalMemoryUsageInBytes,
                discarded:g.buildingDocuments?.stats,blocks:g.cityLights?.loaded?.size,
                night:g.vworld3dFocus?.cityNight,sse:t.memoryAdjustedScreenSpaceError,
                width:v.scene.drawingBufferWidth,scale:v.resolutionScale};
            }""")
            # CDP isolates V8 from the GPU. Keep each memory pool separate
            # and retain the wall-clock correlation for later frame analysis.
            samples.append(dict(**row, run=run, heap=heap['usedSize'], heap_reserved_bytes=heap['totalSize'],
                                backing_store_bytes=heap.get('backingStorageSize'),
                                embedder_heap_bytes=heap.get('embedderHeapUsedSize'),
                                elapsed=(row['time']-epoch)/1000, **(gpu() if gpu else {}),
                                **(server_memory(server) if server else {})))
            if errors or not row['healthy'] or row['status']=='failed' or row['draws']==last:
                store(output,'samples',samples)
                raise ValueError('Failed, hidden or stopped flight')
            if row['status']=='landed':
                break
            last = row['draws']
            page.wait_for_timeout(3000 if speed==1 else 900)
        data = page.evaluate('()=>({marks:bench.marks,draws:bench.draws,frames:bench.frames,cpu:bench.cpu,follow:bench.follow,long:bench.long})')
        store(output,'flight_'+str(run),data)
        check_chain(data['marks'])
        check_follow(data['follow'])
        draws = data['draws']
        lo,hi = (bisect.bisect_left(draws,data['marks'][stage]) for stage in ['takeoff','gate_in'])
        gaps = frame_gaps(draws[lo:hi], data['cpu'][lo:hi], data['frames'])
        laps.append(dict(run=run, frames=frame_stats(draws[lo:hi]), gaps=gaps, follow=data['follow']))
        print('flight', run, laps[-1]['frames'], flush=True)
        store(output,'samples',samples)
        if run==1:
            # A completed sweep ends the probe's requestRender pulse.
            page.evaluate("""()=>new Promise(resolve=>requestAnimationFrame(()=>{
              bench.done=false;
              requestAnimationFrame(function pulse(){aerodtDiagnostics.globe.viewer.scene.requestRender();if(!bench.done)requestAnimationFrame(pulse)});
              resolve();
            }))""")
    report = dict(laps=laps, accelerated=speed!=1)
    if speed==1:
        report['retention'] = retention_windows(samples)
        print('retention',report['retention'], flush=True)
    store(output,'summary',report)
    context.close()


def scene(browser, base, output, recording, speed, pairs=False):
    context = browser.new_context(viewport={'width':1280, 'height':720}, locale='ko-KR')
    page = new_page(context)
    # Reuse the dashboard's configured engine for the bare globe control.
    page.goto(base+START, wait_until='domcontentloaded')
    src = page.locator('link[rel=preload][href$="Cesium.js"]').first.get_attribute('href')
    page.goto(base+'/static/flight_plan.js')
    page.set_content('<body style="margin:0"><div id="empty" style="width:100vw;height:100vh"></div></body>')
    page.add_script_tag(url=src)
    blank = page.evaluate("""async ()=>{
        const viewer = new Cesium.Viewer('empty',{baseLayer:false,baseLayerPicker:false,
            geocoder:false,animation:false,timeline:false,sceneModePicker:false,homeButton:false,
            navigationHelpButton:false,fullscreenButton:false,skyBox:false});
        const draws=[];
        viewer.scene.postRender.addEventListener(()=>draws.push(performance.now()));
        await new Promise(r=>setTimeout(r,5000));
        viewer.destroy();
        return draws;
    }""")
    if len(blank) < 2:
        raise ValueError('Missing bare globe')
    store(output, 'bare', dict(draws=blank, stats=frame_stats(blank)))
    page.goto(base+START+'/operations', wait_until='domcontentloaded')
    page.wait_for_function(READY)
    page.add_style_tag(content='#model-diagnostics,#frame-capture{display:none!important}')
    env = environment(browser, page, recording)
    env['speed'] = speed
    env['scene'] = dict(style='realistic',time='noon',weather='fair',quality='medium')
    plan = json.loads((recording/'plan.json').read_text('utf8'))
    parts = sorted((recording/'states').glob('part-*.jsonl'))
    states = [json.loads(line) for path in parts for line in path.read_text('utf8').splitlines()]
    env['input_sha256'] = {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in [recording/'plan.json',*parts]}
    store(output, 'environment', env)
    session = context.new_cdp_session(page)
    session.send('Profiler.enable')
    session.send('Profiler.setSamplingInterval', {'interval':2000})
    session.send('Profiler.start')
    page.evaluate('bench.captureStart=performance.now()')
    def load():
        page.evaluate(Path(__file__).with_name('ops_scene_probe.js').read_text('utf8'), dict(plan=plan,states=states,pairs=pairs))
    if pairs:
        run_pairs(page,session,output,load)
        store(output,'profile',redact_profile(session.send('Profiler.stop')['profile']))
        context.close()
        return
    load()
    page.screenshot(path=output/'takeoff.jpg',quality=90)
    print('layers ready',page.evaluate('bench.rows.map(r=>r.name)'),flush=True)
    marks = page.evaluate('speed=>bench.replay(speed)',speed)
    print('replay',marks,flush=True)
    page.screenshot(path=output/'restore.jpg',quality=90)
    page.evaluate('()=>bench.sweep()')
    profile = redact_profile(session.send('Profiler.stop')['profile'])
    store(output,'profile',profile)
    data = page.evaluate('bench')
    store(output,'raw',data)
    marks, draws = data['marks'], data['draws']
    check_chain(marks)
    check_follow(data['follow'])
    check_layers(data["rows"])
    require_coverage(marks, draws, (profile['endTime']-profile['startTime'])/1000)
    if data['hidden'] or not profile['samples']:
        raise ValueError('Invalid recording conditions')
    summary = {}
    def window(name, start, end):
        ids = [i for i,t in enumerate(draws) if start <= t <= end]
        if len(ids)<2:
            raise ValueError('No draws for '+name)
        summary[name] = dict(raf=frame_stats([t for t in data['frames'] if start<=t<=end]),
                             post_render=frame_stats([draws[i] for i in ids]),
                             render_cpu=distribution([data['cpu'][i] for i in ids]),
                             long_tasks=sum(t<=end and t+d>=start for t,d in data['long']))
    for row in data['rows']:
        window(row['name'],row['start'],row['end'])
    window('move', marks['move_start'],marks['move_end'])
    stages = ['takeoff','climb','cruise','descent','landing','restore']
    for a,b in zip(stages,stages[1:]):
        window(a,marks[a],marks[b])
    summary['source'] = replay_counts([s['t'] for s in states],[t for _,t in data['clock']])
    summary['first_model_ms'] = marks['first_frame']-marks['first_request']
    store(output,'summary',summary)
    print(summary['move'],summary['source'],flush=True)
    context.close()


def monitor_window(samples, start):
    interval = [row for row in samples if start <= row[0] < start + 10000]
    return dict(count=len(interval),
                max_skew_s=max((abs(a-b) for _,a,b,_ in interval), default=None),
                max_mount_m=max((row[3] for row in interval), default=None))


def vdt(browser, base, output, recording):
    context = browser.new_context(viewport={'width':1280,'height':720},locale='ko-KR')
    page = new_page(context)
    def readonly(route):
        if route.request.method in ('GET','HEAD','OPTIONS') or urlsplit(route.request.url).path.endswith('/vdt/preview'):
            route.continue_()
        else:
            route.abort()
    page.route('**/*', readonly)
    page.goto(base+'/#/uam/flight_test_twin/vdt',wait_until='domcontentloaded')
    page.locator('.fs-mode[data-mode=manual]').click()
    page.locator('.vdt-visual canvas').wait_for()
    store(output,'environment',environment(browser,page,recording))
    page.evaluate("""async ()=>{
        const {DroneScene}=await import('/static/domains/drone/drone_scene.js');
        const render=DroneScene.prototype.render;
        DroneScene.prototype.render=function(state,...args){
          if (!bench.attached && this.map && this.feed){
            bench.attached=true;bench.main=[];bench.second=[];bench.steps=[];
            bench.mounts=[];
            let mainTime;
            this.map.scene.postRender.addEventListener(()=>{
              bench.main.push(performance.now());mainTime=this.pose?.time_s;
            });
            this.feed.scene.postRender.addEventListener(()=>{
              const t=performance.now(),C=this.C,[x,z]=this.model.camera_offset_m;
              bench.second.push(t);
              if(this.preparing || mainTime==null)return;
              const predicted=C.Matrix4.multiplyByPoint(this.pilotMatrix,new C.Cartesian3(x,0,z),new C.Cartesian3());
              bench.mounts.push([t,mainTime,this.pose.time_s,C.Cartesian3.distance(predicted,this.feed.camera.positionWC)]);
            });
          }
          if (bench.attached && state)bench.steps.push([performance.now(),state.time_s]);
          return render.call(this,state,...args);
        };
        bench.entry=performance.now()
    }""")
    page.locator('.fs-actions .adt-btn--primary').click()
    page.locator('.vdt-flight-host[data-ready]').wait_for()
    page.evaluate('bench.interactive=performance.now()')
    page.locator('.vdt-flight-host[data-pad=ready]').wait_for()
    page.evaluate('bench.ready=performance.now()')
    page.wait_for_function('bench.attached')
    button = page.locator('button[data-panel=camera]').first
    if button.get_attribute('aria-pressed') == 'true':
        button.click()
    result = {}
    for label in ['closed','open','closed_again']:
        if label != 'closed':
            button.click()
        page.wait_for_timeout(800)
        start = page.evaluate('performance.now()')
        page.wait_for_timeout(10040)
        block = page.evaluate("""t=>Object.fromEntries(['frames','main','second','steps'].map(k=>
          [k,bench[k].filter(a=>{const at=k==='steps'?a[0]:a;return at>=t && at<t+10000;})]))""",start)
        result[label] = {k:frame_stats(block[k]) for k in ('frames','main','second')}
        result[label]['count'] = len(block['second'])
        result[label]['mount'] = monitor_window(page.evaluate('bench.mounts'), start)
        result[label]['clock_values'] = len({s[1] for s in block['steps']})
        page.screenshot(path=output/(label+'.jpg'),quality=88)
    data = page.evaluate('bench')
    store(output, 'raw',data)
    result['pad_ms'] = data['ready']-data['entry']
    result['controls_ms'] = data['interactive']-data['entry']
    store(output, 'summary',result)
    print(result,flush=True)
    if data['hidden'] or not result['open']['second'] or result['closed']['count'] or result['closed_again']['count']:
        raise ValueError('Unexpected feed visibility')
    opened = result['open']
    if (opened['count'] != opened['mount']['count'] or opened['mount']['max_mount_m'] > .001
            or opened['mount']['max_skew_s'] > .04):
        raise ValueError('Camera mount or simulation time changed')
    if opened['frames']['hz'] >= 25 and opened['frames']['max'] < 45 and abs(opened['count']-250)>1:
        raise ValueError('Monitor missed target on a steady clock')
    context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, required=True, help='Private fixture dashboard only')
    parser.add_argument('--run-id', required=True)
    parser.add_argument('--recording', required=True)
    parser.add_argument('--task', choices=['startup', 'scene', 'vdt','pairs','stability'], required=True)
    parser.add_argument('--mode', choices=['visible', 'headless', 'both'], default='both')
    parser.add_argument('--repeats', choices=[5,20], type=int, default=5)
    parser.add_argument('--speed', type=int, choices=[1,10,30], default=30)
    parser.add_argument('--night', action='store_true', help='Night lighting in a stability run')
    parser.add_argument('--server-memory', action='store_true',
                        help='Record private memory of the local fixture server and children (Windows, psutil)')
    parser.add_argument('--gpu-memory', action='store_true',
                        help='Also record per-browser and system WDDM video memory (Windows stability run)')
    args = parser.parse_args()
    if args.gpu_memory and (args.task != 'stability' or platform.system() != 'Windows'):
        parser.error('--gpu-memory requires --task stability on Windows')
    server = None
    if args.server_memory:
        if args.task != 'stability' or platform.system() != 'Windows':
            parser.error('--server-memory requires --task stability on Windows')
        import psutil
        server = psutil.Process(server_listener(psutil.net_connections(kind='tcp4'), args.port))
    if args.night and args.task != 'stability':
        parser.error('--night requires --task stability')
    for value in (args.recording, args.run_id):
        if not re.fullmatch(r'[\w-]+', value):
            parser.error('Expected a run ID')
    base = 'http://127.0.0.1:'+str(args.port)
    recording = ROOT/'data/workspace/simulation/runs'/args.recording
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        for mode in (['headless','visible'] if args.mode == 'both' else [args.mode]):
            output = ROOT/'data/workspace/logs/runs'/args.run_id/(args.task+'_'+mode)
            output.mkdir(exist_ok=False, parents=True)
            browser = pw.chromium.launch(channel='msedge', headless=mode=='headless', args=['--mute-audio'])
            try:
                if args.task == 'startup':
                    startup(browser, base, output, mode, args.repeats, recording)
                elif args.task == 'stability' and args.gpu_memory:
                    if __package__:
                        from .ops_gpu_memory import gpu_samples
                    else:
                        from ops_gpu_memory import gpu_samples
                    with gpu_samples(browser) as gpu:
                        stability(browser, base, output, recording, args.speed, args.night, gpu, server)
                elif args.task == 'stability':
                    stability(browser, base, output, recording, args.speed, args.night, server=server)
                elif args.task in ('scene','pairs'):
                    scene(browser, base, output, recording, args.speed,args.task=='pairs')
                else:
                    vdt(browser, base, output, recording)
            finally:
                browser.close()


if __name__ == '__main__':
    main()
