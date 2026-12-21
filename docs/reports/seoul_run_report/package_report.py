"""Bundle analysis data and figures with a verified portable hash manifest."""
from pathlib import Path
import json,hashlib,zipfile
ROOT=Path(__file__).resolve().parents[2];OUT=ROOT/'data/workspace/documents/20261009_seoul_run_report'
def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        while b:=f.read(4194304):h.update(b)
    return h.hexdigest()
def main():
    doc=OUT/'seoul_operation_evaluation_report_20261009.docx'
    check=json.loads((OUT/'qa/content_validation.json').read_text(encoding='utf-8'))
    visual=json.loads((OUT/'qa/visual_review.json').read_text(encoding='utf-8'))
    assert check['document_sha256']==visual['document_sha256']==digest(doc)
    text='''서울 수도권 UAM 전일 계획 실행 분석 자료

대상 실행 f7b650d57a75de67-525e41
보고서 작성일 2026년 10월 9일
계획 1,964편, 출발 1,786편, 접지 1,773편, GATE 완료 1,768편.
최종 미완료 196편 = 미출발 178편 + 공중 13편 + 접지 후 5편.

report_data/inputs/recording 원시 사건, 위치, 진단, CSV, 대기와 요약의 바이트 보존본
report_data/inputs/proximity 동일 실행의 정밀 근접 표본과 정책
report_data/inputs/design 2026년 10월 7일 시설·항로 설계 스냅샷
report_data/tables 분석표 25개 CSV, UTF-8 BOM 인코딩
report_data/figures 그림 PNG, 벡터 SVG, 시설별 3D와 배치도 개별 원본
reproduction_code 이번 보고서의 수집·분석·그림·Word·검수 코드
validation 자료 무결성, 별도 native 시험, Word 및 실제 Cesium 검수 기록
manifest.json 각 항목의 SHA256과 크기

가상 날짜는 저장되지 않았다. 2026-09-29 17:19:33.505 KST는 저장 시각이다.
누적 관측 종료 44:16:42.5, 시작 06:30:00, 경과 37시간 46분 42.5초.
CSV의 flown은 접지이며 GATE 완료와 다르다. 요약 flights_remaining은 미출발 수다.
계획 도착 시각이 없는 2편 중 1편은 접지했으므로 접지 지연 분모는 1,772편이다.
체공 hold_seconds, PSU 슬롯 대기, 지상 대기는 서로 다른 지표다.
시설 형상은 날짜가 명시된 참조 설계이며, 원 실행의 완전한 환경 스냅샷은 아니다.
근접 쌍 표본 수는 독립 사고 횟수나 초 단위 지속시간이 아니다.
에너지 record_only 결과를 실제 배터리 비행 가능성으로 해석하지 않는다.

재현 시 AeroDT 프로젝트의 data/workspace/documents/20261009_seoul_run_report에 report_data의 구조를 유지하고
project_support/seoul_run_report에 reproduction_code를 둔다. 기존 동결 입력은 덮어쓰지 않는다.
analyze_run.py는 Python과 NumPy, plot_run.py는 Matplotlib가 필요하다.
verify_run.py의 native 2건은 현재 DLL 및 pytest를 사용하는 별도 도착 허가 보조시험이다.
Word 재생성에는 기존 울산 참조 DOCX와 qa/template의 보존 계약, bundled python-docx 런타임이 필요하다.
현재 데이터 분석을 다시 하는 데 새 시뮬레이션 실행은 필요하지 않다.
serve_review.py는 127.0.0.1:18843의 읽기 전용 Cesium 관측 화면이다.
렌더 PDF와 페이지 PNG는 품질 검수 중간물이며 이 자료 묶음의 전달 대상에서 제외했다.
'''
    (OUT/'readme.txt').write_text(text,encoding='utf-8')
    files=[(OUT/'readme.txt','readme.txt')]
    for folder in ['inputs','tables','figures']:
        files.extend((p,'report_data/'+p.relative_to(OUT).as_posix()) for p in sorted((OUT/folder).rglob('*')) if p.is_file())
    for name in ['summary.json','environment.json','routes_observed.json','replay_data.json','critical_event_timelines.json','figure_captions.json']:
        files.append((OUT/name,'report_data/'+name))
    files.extend((p,'reproduction_code/'+p.name) for p in sorted(Path(__file__).parent.iterdir()) if p.is_file() and p.suffix in ('.py','.ps1','.cjs','.html'))
    for name in ['data_validation.json','integrity_validation.json','native_toolchain_check.json','content_validation.json','visual_review.json','template_fidelity.json','web_visual_review.json']:
        files.append((OUT/'qa'/name,'validation/'+name))
    records=[{'file':n,'bytes':p.stat().st_size,'sha256':digest(p)} for p,n in files]
    archive=OUT/'seoul_run_figures_and_data_20261009.zip'
    with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=6,allowZip64=True) as z:
        for p,name in files:z.write(p,name)
        z.writestr('manifest.json',json.dumps({'scenario_id':'f7b650d57a75de67-525e41','document_sha256':digest(doc),'files':records},ensure_ascii=False,indent=2))
    with zipfile.ZipFile(archive) as z:
        assert z.testzip() is None
        for item in records:
            h=hashlib.sha256();size=0
            with z.open(item['file']) as f:
                while b:=f.read(4194304):h.update(b);size+=len(b)
            assert h.hexdigest()==item['sha256'] and size==item['bytes'],item['file']
    result={'status':'passed','files':len(records)+1,'archive':str(archive),'bytes':archive.stat().st_size,'sha256':digest(archive),'every_member_hash_verified':True}
    (OUT/'qa/package_validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(result,ensure_ascii=False))
if __name__=='__main__':main()
