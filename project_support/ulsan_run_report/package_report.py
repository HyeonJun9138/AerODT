"""Bundle frozen evidence, extracted coordinates and figures with verified hashes."""
from pathlib import Path
from datetime import datetime,timezone
import csv,json,hashlib,zipfile,sys
ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'data/workspace/documents/20261008_ulsan_run_report'
DEST=OUT/'ulsan_operation_figures_and_data_20261008.zip'

def load(name):return json.loads((OUT/name).read_text(encoding='utf-8'))
def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        while b:=f.read(4*1024*1024):h.update(b)
    return h.hexdigest()
def csvwrite(path,rows,fields):
    with path.open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.DictWriter(f,fieldnames=fields,extrasaction='ignore');w.writeheader();w.writerows(rows)

def main():
    # Match figure 1's saved operational network, including generated FATO coordinates.
    network=load('inputs/saved_operating_snapshot.json')['metadata']['network']
    nodes={r['id']:r for r in network['nodes']+network.get('fatos',[]) if r['latitude']<36}
    csvwrite(OUT/'tables/ulsan_route_nodes.csv',nodes.values(),['id','name','latitude','longitude','altitude_m','altitude_reference','vertiport_id','role'])
    links=[]
    for r in network['links']:
        a,b=nodes.get(r['from']),nodes.get(r['to'])
        if a and b:
            links.append({**r,'from_latitude':a['latitude'],'from_longitude':a['longitude'],'to_latitude':b['latitude'],'to_longitude':b['longitude']})
    csvwrite(OUT/'tables/ulsan_route_links.csv',links,['id','from','to','name','segment','width_m','from_latitude','from_longitude','to_latitude','to_longitude'])
    routes=load('routes_observed.json')
    csvwrite(OUT/'tables/observed_track_sample_20s.csv',({'flight_id':flight,'time_s':r[0],'latitude':r[1],'longitude':r[2],'altitude_m':r[3],'phase':r[4]} for flight,rows in routes.items() for r in rows),['flight_id','time_s','latitude','longitude','altitude_m','phase'])
    s=load('summary.json')
    readme='''울산 단독 운항 결과 자료 묶음 | 2026-10-08

분석 대상: 9d3eee8b8683bfc1-358709, 가상 운용일 2026-10-07.
80대, 울산 10시설, 계획 1,141편. 보고서의 기준은 안정적으로 수집한
일시정지 스냅샷 233498.9초(누적 64:51:39)이다.
나중에 원 서버가 다시 진행 중인 상태로 관측됐지만, 이후 상태를 이
스냅샷에 섞지 않았다. 보고서 작업은 원 서버에 운항 제어 명령을 보내지 않았다.

주요 결과
- 계획 종료 21:29:57: GATE 완료 952편(83.4%).
- 관측 종료: 출발 1,044편, 접지 1,036편, GATE 완료 1,030편(90.3%).
- 미완료 111편 = 공중 8 + 접지 후 GATE 대기 6 + 미출발 97.
- 마지막 GATE 완료 뒤 37시간 57분 32초 동안 추가 완료가 없었다.
- 원래 정밀 근접 기록 최소 3D 표본 거리 1.645069659m.
  같은 기체/시각의 반올림 궤적 독립 계산은 1.651420730m.
- 조종기 실패 이벤트 0건은 전체 운용 적합성 통과를 의미하지 않는다.
- 에너지 고갈 경고 703편. record_only 정책은 물리 비행을 중단시키지 않는다.

파일 구성
figures/ : 보고서 그래프 PNG와 SVG, 10시설 3D/배치도, Cesium 관측 화면.
tables/flights.csv : 전체 1,141편 계획/관측 사건/지연/완료/미완료.
tables/facilities.csv : 울산 10시설 좌표와 처리 실적.
tables/ulsan_route_nodes.csv : 그림 1과 같은 보존 운항 항로망의 울산 좌표.
tables/ulsan_route_links.csv : 연결 양끝의 위경도와 항로 구간 설정.
tables/observed_track_sample_20s.csv : 약 20초 이상 간격의 관측 좌표 추출.
  이는 원시 궤적 전체가 아니다. 전체는 inputs/recording/tracks.jsonl이다.
tables/unfinished_flights.csv : 진행 중 미완료 14편. 미출발 97편은 flights.csv 참조.
tables/source_pair_minima.csv : 원래 proximity 기록의 기체 쌍별 최소값.
tables/rounded_track_pair_screen.csv : 명시한 공중 단계에서 보조 근접 조건 검사.
inputs/ : 원본 복사, 상태/API 수집, 계획/시설/항로 근거, 크기/SHA256 manifest.
summary.json : 최종 지표와 분모. environment.json : 시설과 보존 정책.
qa/ : 자료 대조, 문서 검수, 별도 native 시험 및 화면 관측의 검사 기록.
native_validation_logs/ : 별도 보조 시험 2건의 실행 출력과 JUnit XML.
code/ : 이번 보고서의 수집/분석/그림/Word/검수/압축 코드.
package_manifest.json : 이 묶음의 각 파일 크기와 SHA256.

해석 규칙
1. actual_*가 빈 값이면 아직 사건이 발생하지 않았다. 0초 완료로 바꾸지 않는다.
2. CSV의 *_delta_s와 *_delay_s는 원시 부호 있는 차이를 보존한다.
   보고서와 summary.json의 지연 분포는 max(0, 실제-계획)이다.
3. 접지와 GATE 완료를 구분한다. 접지 지연/정시율의 분모는 접지 1,036편.
   계획 전체 완료율의 분모는 미출발을 포함한 1,141편이다.
4. 공중 미완료 8편의 대기시간은 관측 종료까지의 하한이다.
   hold_s는 조종사 누적 체공 대기이며 PSU 허가 대기 및 진단 명령 구간과 다르다.
5. 123,997은 수평120m 미만 AND 수직45m 미만인 기체 쌍 표본 수이다.
   초, 독립 사건 수, 충돌 수, 승인 기준 위반 수가 아니다.
   궤적 단계 climb/cruise/descent/hold/landing을 대상으로 했으며 실제
   airborne 플래그는 해당 파일에 없다. 표본 간격은 최대 약 1.6초이다.
6. 원래 정밀 proximity는 적어도 한 기체가 airborne인 쌍을 대상으로 한다.
   최소 사례는 둘 다 상승/대기 단계였다. 표본 간 연속 최소나 형상 충돌은 미계산.
7. tracks 파일은 상태 카운터보다 59행 적고 약 5.2초 앞에서 끝난다.
   원래 파일 바이트를 보존했으며 버퍼 꼬리를 만들어 채우지 않았다.
8. 승객 실적은 사건을 마친 편에 배정된 인원의 합이다. 실측 인원 이동이 아니다.
9. 플랫폼 높이는 모델 설정값이다. 주소, 지형 고도, 공인 부지 경계를 대신하지 않는다.
10. 24시를 넘는 값은 같은 운용일의 누적 시각이다. 여러 날의 완료된 반복시험이 아니다.
11. 시설 그림은 같은 좌표/형상/FATO 역할이 확인된 기존 실제 Cesium 렌더이다.
    신명로 VP034는 F1/F4 이륙·F2/F3 착륙, 나머지 9시설은 F1/F3 이륙·F2/F4 착륙.
12. 원 실행 시점 DLL/모델 파일 해시는 별도 확보되지 않았다.
    현재 native 도착 권한 시험 2건은 보조 검증이며 원래 1,141편의 재실행이 아니다.

재현 안내
코드는 AeroDT 프로젝트 환경을 전제로 한다. code/ulsan_run_report의 파일을
project_support/ulsan_run_report에 두고, 입력과 파생 파일을
data/workspace/documents/20261008_ulsan_run_report에 배치한다.
동결 입력이 있으면 collect_run.py를 다시 실행하지 않는다. 이 코드는
같은 보고서 디렉터리의 동결 manifest를 덮어쓰지 않도록 보호한다.
analyze_run.py는 전체 원시 사건/궤적을 순회한다. plot_run.py는 matplotlib와
맑은 고딕 및 기존 시설 그림 아카이브를 사용한다. 수록한 시설 PNG/SVG는
해당 아카이브에서 그대로 보존한 파일이다.
build_report.py는 어제 Word의 보존된 reference.docx와 inventory를 사용한다.
이 자료 ZIP에는 어제 전체 Word나 검수용 PDF/페이지 PNG를 중복 수록하지 않았다.
Word 재작성은 기존 작업 폴더의 qa/template/reference.docx가 필요하다.
render_report.ps1은 별도 숨김 Word 인스턴스로 필드를 갱신한 검수 PDF를 만들고,
패키지 render_docx의 래스터화와 validate_document.py 및 페이지 시각 검수를 거쳤다.
이번 보고서는 37쪽, 그림 26개, 표 26개이다.
'''
    (OUT/'readme_ko.txt').write_text(readme,encoding='utf-8-sig')
    files={}
    for folder in ['inputs','tables','figures']:
        for p in sorted((OUT/folder).rglob('*')):
            if p.is_file():files[p.relative_to(OUT).as_posix()]=p
    for name in ['summary.json','environment.json','unfinished_details.json','critical_event_timelines.json','routes_observed.json','replay_data.json','figure_captions.json','report_structure.json','readme_ko.txt']:
        files[name]=OUT/name
    for name in ['data_validation.json','integrity_validation.json','native_toolchain_check.json','web_visual_review.json','template_fidelity.json','content_validation.json','visual_review.json','source_preservation.json','original_status_at_report_end.json']:
        files['qa/'+name]=OUT/'qa'/name
    for name in ['artifact.md','reference_inventory.json']:
        files['qa/template/'+name]=OUT/'qa/template'/name
    for p in sorted((ROOT/'project_support/ulsan_run_report').iterdir()):
        if p.suffix in {'.py','.ps1','.html'}:files['code/ulsan_run_report/'+p.name]=p
    native=load('qa/native_toolchain_check.json')['run_id']
    for p in sorted((ROOT/'data/workspace/logs/runs'/native).iterdir()):
        if p.is_file():files['native_validation_logs/'+p.name]=p
    inventory=[{'file':name,'bytes':p.stat().st_size,'sha256':digest(p)} for name,p in files.items()]
    manifest={'schema_version':1,'created_utc':datetime.now(timezone.utc).isoformat(),'scenario_id':s['scenario_id'],'snapshot_s':s['end_s'],'route_coordinate_nodes':len(nodes),'route_coordinate_links':len(links),'files':inventory,'note':'QA PDFs, page images and old reference DOCX are intentionally excluded.'}
    (OUT/'package_manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
    with zipfile.ZipFile(DEST,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for name,p in files.items():z.write(p,name)
        z.write(OUT/'package_manifest.json','package_manifest.json')
    print('PACKAGE_WRITTEN',DEST.stat().st_size,flush=True)
    with zipfile.ZipFile(DEST) as z:
        assert len(z.namelist())==len(files)+1
        for item in inventory:
            assert z.getinfo(item['file']).file_size==item['bytes']
            h=hashlib.sha256()
            with z.open(item['file']) as f:
                while b:=f.read(4*1024*1024):h.update(b)
            assert h.hexdigest()==item['sha256'],item['file']
        assert json.loads(z.read('package_manifest.json'))==manifest
    result={'status':'passed','files':len(files)+1,'bytes':DEST.stat().st_size,'sha256':digest(DEST),'archive':str(DEST),'route_coordinate_nodes':len(nodes),'route_coordinate_links':len(links),'checks':'All member CRC, size and SHA256 verified after compression.'}
    (OUT/'qa/package_validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(result,ensure_ascii=False))

if __name__=='__main__':main()
