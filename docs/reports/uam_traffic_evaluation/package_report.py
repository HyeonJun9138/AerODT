"""Package figures, tabular evidence and reproducible study sources."""
from pathlib import Path
import csv,json,hashlib,zipfile
from datetime import datetime,timezone
ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'
DEST=OUT/'uam_traffic_evaluation_figures_and_data_20261007.zip'

README='''# 중고밀도 UAM 교통흐름 시험평가 자료

이 자료는 2026-10-07 Word 보고서의 그림과 원시 근거입니다.
Word 본문은 별도 제공하며, 여기에는 PDF 렌더 등 내부 검수 이미지를 넣지 않았습니다.

## 우선 확인할 파일
- analysis_summary.json: 전체 실행 집계
- tables/native_cases.csv: 사건 기반으로 검증된 90회 실행 지표
- tables/native_flights.csv: 720개 계획 편의 실제 시각과 관측 종료 상태
- tables/reservation_summary.csv, reservation_paired_effects.csv: 20시드 평균과 95% 신뢰구간
- tables/vertiport_inventory.csv, route_nodes.csv, route_links.csv: 좌표·시설·항로 추출
- normalized_native_results.json: 사건 기반 출발 지연으로 정규화한 결과
- sources.json: 외부 1차 자료와 사용 범위
- qa/data_validation.json: 원시 사건과 산출 지표의 교차 검증
- function_checks.json 및 function_evidence: 91 통과 및 1 실패의 원본 기록

## 단위와 중요한 구분
예약 모형의 회/시간은 도착과 출발을 각각 1회로 센 movement입니다.
1,141편은 보존된 원래 운항 계획이며 이번에 전편을 비행한 실적이 아닙니다.
이번 native 시험은 90회, 매회 8편, 최대 1시간의 유한 수요입니다.
근접 표본은 수평 120 m 미만 및 수직 45 m 미만을 동시에 만족하는 공중 기체 쌍을 1초마다 집계합니다.
이는 승인된 법적 분리 기준이나 사고 건수가 아닙니다. 재생용 위치와 timeseries.csv는 5초 기록입니다.
0건이라는 결과는 해당 검사와 표본 범위의 관측입니다.

## 원시 기록의 초기 지표와 최종 분석
run_evidence의 최초 result.json/flights.csv는 실행 중 작성된 원본을 보존합니다.
그 원본의 actual_off_s와 departure_delay는 첫 임무 배정 표본을 사용한 초기 집계이며,
block_elapsed_s는 요청부터 완료까지의 경과입니다. 보고서의 실제 off-block 지연 또는 block 시간으로 사용하지 마십시오.
최종 tables/native_flights.csv는 mission_event의 off_block/takeoff/touchdown/in_block 시각으로 재산출했습니다.
최종 실제 block 시간은 actual_block_s, 요청부터 완료 시간은 request_to_completion_s입니다.
normalized_native_results.json은 같은 사건 기반 출발 지연을 사용하며 초기 값을 initial_assignment_*에 보존합니다.
원시 이벤트를 수정하거나 실패를 삭제하지 않았습니다.

## 재현 환경
저장소 C:/AeroDT와 Windows용 현재 native 모델 DLL이 필요합니다.
inputs/manifest.json의 생산 코드와 DLL SHA256을 실행 환경과 대조하십시오.
스크립트는 원래 project_support/uam_traffic_evaluation 위치와 저장소 구조를 기준으로 작성되어 있습니다.
재실행은 다른 출력 경로를 지정한 복사본에서 하십시오. 현재 출력 폴더에 재수집하여 입력을 덮어쓰지 마십시오.
예약 계산: Python 표준 라이브러리. 그림: matplotlib/numpy 및 맑은 고딕.
문서: 번들 Python의 python-docx/Pillow, Word PDF 출력과 패키지 render_docx의 시각 검수.
production_dependency_sources는 보고서 작성 때의 Python 소스 복사본이며 저장소 전체나 DLL 배포본이 아닙니다.

## 디렉터리
inputs: 동결된 설계·운용 설정·계획과 원본 해시
reservation: 신규 1,480회 개별 결과와 그룹 연결
native: 90회 개별 실행 요약. 초기 지연 지표는 위의 원시 기록 주의사항을 적용합니다.
prior_reservation: 기존 4,640회 계산 데이터와 모형 코드
run_evidence/<run_id>: 90회 실제 비행 실행의 사건·표본·경로·입력
figures: PNG 및 SVG. 시설 그림과 Cesium 화면은 원래 래스터 자료입니다.
reproduction: 이번 수집·시험·분석·그림·문서·자료 검증 코드
package_manifest.json: 자료별 크기와 SHA256. ZIP CRC도 검증했습니다.
'''

def main():
    assert json.loads((OUT/'qa/data_validation.json').read_text(encoding='utf-8'))['native_cases']==90
    (OUT/'README.txt').write_text(README,encoding='utf-8-sig')
    files={}
    def add(source,name):
        assert source.is_file(),source
        assert name not in files,name
        files[name]=source
    for folder in ('inputs','reservation','native','tables','figures'):
        for p in (OUT/folder).rglob('*'):
            if p.is_file():add(p,p.relative_to(OUT).as_posix())
    for name in ('README.txt','analysis_summary.json','normalized_native_results.json','sources.json','function_checks.json','figure_captions.json','report_structure.json'):
        add(OUT/name,name)
    for name in ('data_validation.json','visual_review.json','content_validation.json','web_visual_review.json'):
        add(OUT/'qa'/name,'qa/'+name)
    for p in Path(__file__).parent.glob('*'):
        if p.is_file():add(p,'reproduction/'+p.name)
    prior=ROOT/'data/workspace/documents/20261007_vertiport_capacity'
    for p in (prior/'data').rglob('*.csv'):add(p,'prior_reservation/'+p.relative_to(prior).as_posix())
    for p in (ROOT/'project_support/vertiport_capacity_study').glob('*.py'):add(p,'prior_reservation/code/'+p.name)
    add(prior/'sources.json','prior_reservation/sources.json')
    with (OUT/'tables/native_cases.csv').open(encoding='utf-8-sig',newline='') as f:cases=list(csv.DictReader(f))
    for c in cases:
        folder=ROOT/'data/workspace/logs/runs'/c['run_id']
        for p in folder.iterdir():
            if p.is_file() and p.suffix in ('.json','.jsonl','.csv'):
                add(p,'run_evidence/'+c['run_id']+'/'+p.name)
    checks=json.loads((OUT/'function_checks.json').read_text(encoding='utf-8'))
    for p in (ROOT/'data/workspace/logs/runs'/checks['run_id']).iterdir():
        if p.is_file():add(p,'function_evidence/'+p.name)
    manifest=json.loads((OUT/'inputs/manifest.json').read_text(encoding='utf-8'))
    for item in manifest['code']:
        add(ROOT/item['path'],'production_dependency_sources/'+item['path'])
    records=[]
    for name,path in sorted(files.items()):
        records.append({'file':name,'bytes':path.stat().st_size,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
    package={'created_utc':datetime.now(timezone.utc).isoformat(),'files':records,'note':'Original raw draft metrics are preserved. Read README.txt and use final tables.'}
    with zipfile.ZipFile(DEST,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for name,path in sorted(files.items()):z.write(path,name)
        z.writestr('package_manifest.json',json.dumps(package,ensure_ascii=False,indent=2))
    with zipfile.ZipFile(DEST) as z:
        assert z.testzip() is None
        for r in records:
            data=z.read(r['file']);assert len(data)==r['bytes'];assert hashlib.sha256(data).hexdigest()==r['sha256']
    result={'status':'passed','archive':str(DEST),'files':len(records)+1,'bytes':DEST.stat().st_size,'sha256':hashlib.sha256(DEST.read_bytes()).hexdigest(),'crc_verified':True,'all_member_hashes_verified':True}
    (OUT/'qa/package_validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(result,ensure_ascii=False))
if __name__=='__main__':main()
