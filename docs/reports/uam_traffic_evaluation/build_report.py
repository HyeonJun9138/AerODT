"""Build the Korean evaluation report with the bundled document runtime."""
from pathlib import Path
from collections import Counter
import csv
import json
import statistics as st
import sys
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from PIL import Image

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'
DEST=OUT/'uam_traffic_evaluation_report_20261007.docx'
DRAFT='--layout-draft' in sys.argv
if DRAFT:
    (OUT/'qa').mkdir(exist_ok=True)
    DEST=OUT/'qa/layout_draft.docx'
def read(name):
    with (OUT/'tables'/name).open(encoding='utf-8-sig',newline='') as f:return list(csv.DictReader(f))
def num(r,k):return float(r[k]) if r.get(k) not in ('',None) else 0.
def fmt(v,d=1):return f'{v:,.{d}f}'
def avg(rows,k):return st.mean(num(r,k) for r in rows) if rows else 0.
def total(rows,k):return sum(num(r,k) for r in rows)
def clock(v):
    s=round(float(v));return f'{s//3600:02d}:{s//60%60:02d}:{s%60:02d}'

S=json.loads((OUT/'analysis_summary.json').read_text(encoding='utf-8'))
CASES=read('native_cases.csv');FLIGHTS=read('native_flights.csv');RES=read('reservation_summary.csv')
PAIR=read('reservation_paired_effects.csv');PORTS=read('vertiport_inventory.csv')
FROZEN=json.loads((OUT/'inputs/frozen.json').read_text(encoding='utf-8'))
CAP=json.loads((OUT/'figure_captions.json').read_text(encoding='utf-8'))
assert DRAFT or len(CASES)==90, 'Wait for all 90 unique native cases before publishing.'
assert S['reservation_unique_new']==1480
assert S['function_statuses']=={'passed':91,'failed':1}
COND={'normal':'정상','single_closure':'초기 단일 폐쇄','all_closure':'초기 전면 폐쇄','geometry_guard':'기하 분리 적용',
      'approach_single_closure':'접근 단일 폐쇄','approach_all_closure':'접근 전면 폐쇄'}
LAYOUT={'compact':'집중 공통','linear':'선형','y_merge':'Y 합류','twin':'이중 가지','fan':'4갈래','ring':'순환','compact_independent':'집중 독립'}
REGION={'seoul':'서울','ulsan':'울산'}
doc=Document();sec=doc.sections[0]
sec.page_width=Inches(8.5);sec.page_height=Inches(11)
sec.top_margin=Inches(.7);sec.bottom_margin=Inches(.65);sec.left_margin=sec.right_margin=Inches(.75)
sec.header_distance=sec.footer_distance=Inches(.3)
for name in ('Normal','Title','Subtitle','Heading 1','Heading 2','Heading 3','Caption','Header','Footer'):
    style=doc.styles[name];style.font.name='맑은 고딕';style.font.color.rgb=RGBColor(0,0,0)
    style.element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'),'맑은 고딕')
    style.font.size=Pt(11)
    style.paragraph_format.line_spacing=1.22
    style.paragraph_format.space_after=Pt(7)
    snap=OxmlElement('w:snapToGrid');snap.set(qn('w:val'),'0');style.element.get_or_add_pPr().append(snap)
    for p in style.element.findall('.//'+qn('w:pBdr')):p.getparent().remove(p)
doc.styles['Title'].font.size=Pt(28);doc.styles['Title'].font.bold=True
doc.styles['Subtitle'].font.size=Pt(14)
doc.styles['Subtitle'].font.italic=False
doc.styles['Heading 1'].font.size=Pt(19);doc.styles['Heading 1'].font.bold=True
doc.styles['Heading 1'].paragraph_format.space_after=Pt(13)
doc.styles['Heading 2'].font.size=Pt(12);doc.styles['Heading 2'].font.bold=True
doc.styles['Heading 2'].paragraph_format.space_before=Pt(10)
doc.styles['Caption'].font.size=Pt(9);doc.styles['Caption'].paragraph_format.line_spacing=1.1
doc.styles['Caption'].font.bold=False
doc.styles['Caption'].paragraph_format.space_after=Pt(10)
doc.styles['Header'].font.size=Pt(8);doc.styles['Footer'].font.size=Pt(8)
doc.core_properties.title='중고밀도 UAM 교통흐름 시나리오 시험 및 적합성 평가'
doc.core_properties.subject='서울과 울산 운용 환경의 수요 수용성 비행 절차와 장애 대응 평가'
doc.core_properties.author='AeroDT 분석 자료'
doc.core_properties.keywords='UAM, 울산, 서울, 버티포트, 항로, 시뮬레이션, 적합성 평가'
sec.header.paragraphs[0].text='AeroDT  중고밀도 UAM 교통흐름 시나리오 시험 및 적합성 평가'
if DRAFT:sec.header.paragraphs[0].text='내부 레이아웃 검수용 초안  계산 진행 중  본문 수치 최종 아님'
foot=sec.footer.paragraphs[0];foot.alignment=WD_ALIGN_PARAGRAPH.RIGHT
foot.add_run('2026년 10월 7일  |  ')
field=OxmlElement('w:fldSimple');field.set(qn('w:instr'),'PAGE');foot._p.append(field)
fig_n=0;table_n=0;pages=[]
def p(text='',bold=False,size=None):
    v=doc.add_paragraph();r=v.add_run(text);r.bold=bold
    if size:r.font.size=Pt(size)
    return v
def h(text):return doc.add_paragraph(text,'Heading 2')
def page(title):
    pages.append(title);para=doc.add_paragraph(title,'Heading 1');para.paragraph_format.page_break_before=True
def table(headers,rows,widths=None,small=9.5):
    global table_n
    table_n+=1
    t=doc.add_table(rows=1,cols=len(headers));t.alignment=WD_TABLE_ALIGNMENT.CENTER;t.autofit=False
    if widths is None:widths=[7/len(headers)]*len(headers)
    for c,w in zip(t.columns,widths):c.width=Inches(w)
    for i,v in enumerate(headers):t.rows[0].cells[i].text=str(v)
    for row in rows:
        for c,v in zip(t.add_row().cells,row):c.text=str(v)
    borders=OxmlElement('w:tblBorders')
    for side in ('top','left','bottom','right','insideH','insideV'):
        e=OxmlElement('w:'+side);e.set(qn('w:val'),'single');e.set(qn('w:sz'),'4');e.set(qn('w:color'),'D9D9D9');borders.append(e)
    t._tbl.tblPr.append(borders)
    for ri,row in enumerate(t.rows):
        trpr=row._tr.get_or_add_trPr();nosplit=OxmlElement('w:cantSplit');trpr.append(nosplit)
        if ri==0:
            repeat=OxmlElement('w:tblHeader');trpr.append(repeat)
        for ci,c in enumerate(row.cells):
            c.width=Inches(widths[ci]);c.vertical_alignment=WD_CELL_VERTICAL_ALIGNMENT.CENTER
            pr=c._tc.get_or_add_tcPr();marg=OxmlElement('w:tcMar')
            for side in ('top','left','bottom','right'):
                el=OxmlElement('w:'+side);el.set(qn('w:w'),'85' if side in ('top','bottom') else '95');el.set(qn('w:type'),'dxa');marg.append(el)
            pr.append(marg)
            if ri==0:
                sh=OxmlElement('w:shd');sh.set(qn('w:fill'),'E7EEF3');pr.append(sh)
            for para in c.paragraphs:
                para.paragraph_format.space_after=Pt(0);para.paragraph_format.space_before=Pt(0);para.paragraph_format.line_spacing=1.12
                para.alignment=WD_ALIGN_PARAGRAPH.LEFT if ci==0 or widths[ci]>1.8 else WD_ALIGN_PARAGRAPH.CENTER
                for r in para.runs:r.font.size=Pt(small);r.bold=(ri==0);r.font.color.rgb=RGBColor(0,0,0)
    gap=doc.add_paragraph();gap.paragraph_format.line_spacing=1;gap.paragraph_format.space_after=Pt(4)
    gap.add_run().font.size=Pt(3)
    return t
def fig(name,caption=None,width=7,height_max=4.65):
    global fig_n
    path=OUT/'figures'/(name+'.png');assert path.exists(),path
    im=Image.open(path);w,hg=im.size;display=min(width,height_max*w/hg)
    para=doc.add_paragraph();para.alignment=WD_ALIGN_PARAGRAPH.CENTER
    para.paragraph_format.line_spacing=1.;para.paragraph_format.space_after=Pt(3);para.paragraph_format.keep_with_next=True
    para.add_run().add_picture(str(path),width=Inches(display))
    fig_n+=1;c=doc.add_paragraph(f'그림 {fig_n}  '+(caption if caption is not None else CAP.get(name,name)),'Caption')
    return c
def rr(label,demand=120,group='intervention'):
    return next(r for r in RES if r['group']==group and r['label']==label and num(r,'demand_mov_h')==demand)
def choose(region=None,condition=None,interval=None):
    return [r for r in CASES if (region is None or r['region']==region) and (condition is None or r['condition']==condition) and (interval is None or num(r,'interval_s')==interval)]
def condition_table(region,conditions):
    rows=[]
    for iv in (30,120,240):
        for cond in conditions:
            a=choose(region,cond,iv)
            rows.append([iv,COND[cond],f"{int(total(a,'completed'))}/{len(a)*8}",f"{int(total(a,'touchdowns'))}/{len(a)*8}",fmt(avg(a,'departure_delay_p95_s')/60),fmt(avg(a,'screen_pair_seconds'),0)])
    table(['간격 초','조건','GATE','접지','출발 p95 분','근접 쌍초'],rows,[.55,1.6,.7,.7,1.1,1.1],9)

# Cover
pages.append('표지')
doc.add_paragraph('중고밀도 UAM 교통흐름\n시나리오 시험 및 적합성 평가','Title')
doc.add_paragraph('서울과 울산 운용 환경의 수요 수용성 및 운항 절차 평가','Subtitle')
p('2026년 10월 7일',size=12)
p('본 보고서는 AeroDT에 저장된 서울권·울산권의 버티포트와 항로를 출발점으로, 수요 집중이 처리량과 대기에 미치는 영향, 실제 비행 중 자원 배정의 순서, 시설 폐쇄 후 대응을 검토한다. 기존 개념설계 분석에 새로운 반복 시험과 실제 동역학 실행을 연결하여 다음 개발과 실증 준비의 우선순위를 정리했다.')
p('평가 결과, 시설 배치와 운영 정책을 비교할 분석 기반과 운항 절차의 일부 불변조건은 확인되었다. 다만 근접 비행 표본과 내부 거리 회귀시험 실패가 남아 있어, 현 단계의 적용 판단은 시뮬레이션 기반 설계 검토와 제한된 후속 시험으로 한정한다. 운항 용량의 확대는 지연 목표와 분리 성능을 함께 개선하는 조건으로 추진해야 한다.',bold=True)
table(['수집 및 시험 범위','확보한 증거'],[
    ['운용 환경','버티포트 28곳  항로 지점 246개  연결 486개'],
    ['예약 모형','기존 4,640회와 추가 1,480회  합계 6,120회'],
    ['실제 동역학 교통 시나리오',f"90회  계획 {S['native_planned']:,}편  지역별 8대 혼합 기체"],
    ['기능 및 native 회귀시험','91개 통과  1개 실패'],
    ['추적 자료','좌표 CSV  사건 로그  반복 결과  그래프  재현 코드']
],[2.15,4.85],10)
p('수치는 개발 시뮬레이션의 결과다. 실제 운송 실적, 운항 허가, 기체 인증 또는 승인된 분리 기준의 충족을 뜻하지 않는다.',size=10)

page('1 핵심 결과와 적용 판단')
base=rr('base_balanced');ideal=rr('ideal_shared_balanced')
p(f"예약 모형에서 수요 120회/시간의 4갈래 배치 처리량은 {num(base,'throughput_mov_h'):.1f}회/시간이었다. 그러나 반복별 도착 지연 p95의 평균은 {num(base,'p95_arrival_delay_s')/60:.1f}분으로, 본 연구의 5분 목표를 초과했다. 독립 경로와 주기장 공유를 가정한 비교안은 처리량 {num(ideal,'throughput_mov_h'):.1f}회/시간, 지연 {num(ideal,'p95_arrival_delay_s')/60:.1f}분으로 개선되었지만 같은 목표에는 미달했다.")
p(f"서울·울산 90회 실제 동역학 시나리오에서는 계획 {S['native_planned']}편 중 {S['native_completed']}편이 1시간 관측 범위 안에서 GATE까지 완료했고, {S['native_touchdowns']}편이 접지했다. native 조종기 실패 사건은 {S['pilot_failures']}건이었다. 미완료 편은 관측 종료 시점의 상태를 그대로 남겼으며, 실패로 단정하거나 분석에서 제거하지 않았다.")
p(f"연구용 수평 120 m·수직 45 m 동시 미달 점검은 {S['cases_with_screen']}개 시나리오에서 {S['screen_pair_seconds']:,} 기체 쌍·초가 관측되었다. 90회 중 최소 표본 3차원 거리는 {min(num(r,'minimum_sampled_3d_m') for r in CASES):.3f} m였다. 별도 4대 동시 운항 회귀시험도 12.445 m로 내부 30 m 초과 조건을 만족하지 못했다. 완료율이나 자원 배정 성공만으로 공중 분리 적합성을 판단할 수 없다.")
table(['평가 항목','판단','판단의 조건'],[
 ['설계 대안 비교','활용 가능','동일 예약 가정과 관측 창에서 상대 비교'],
 ['절차의 자동화 일관성','관측 범위에서 확인','권한·접지·GATE 순서 및 표본별 점유 검사'],
 ['실제 비행 처리 능력','조건부','지역당 두 시설과 8편의 유한 수요'],
 ['공중 분리 성능','개선 필요','근접 표본과 거리 회귀 실패 원인 해소'],
 ['사람의 업무 수행 적합성','미평가','관제사·조종사·운영자 참여 시험 필요'],
 ['상용 운용 및 실증 승인','판단 범위 밖','기상·장애물·통신·실기체 검증 필요']
],[1.5,1.35,4.15])
h('보고서의 읽는 순서')
p('2~6장은 설정과 시험 방법, 7~9장은 예약 모형과 실제 비행 결과, 10~12장은 절차·장애 대응·개선 전략을 다룬다. 부록에는 좌표, 시험별 결과, 재현 방법을 수록했다. 그림 원본과 수치 표는 별도 자료 묶음에서 편집할 수 있다.')

page('2 평가 질문과 증거의 범위')
p('요구되는 성과는 다양한 조건에서 안정성과 효율성을 확인하고, 운용 주체의 기능과 절차를 평가하며, 개선 방향을 실행 가능한 시험으로 연결하는 것이다. 이를 아래의 질문과 지표로 구체화했다.')
table(['평가 질문','주요 증거','해석 범위'],[
 ['수요 증가를 얼마나 수용하는가','예약 처리량  지연 p95  적체 성장','7개 배치의 자원 병목과 서비스 수준'],
 ['실제로 비행하고 도착하는가','이륙  접지  GATE 완료  기체 단계','두 지역의 native 유한 수요 묶음'],
 ['교통이 집중될 때 근접하는가','표본 최소 거리  동시 분리 미달','1초 관측 연구용 진단'],
 ['주체 사이 절차가 일관되는가','요청  최종 권한  접지  GATE 사건','소프트웨어 역할과 사건 순서'],
 ['폐쇄가 실제로 도착을 방해하는가','주입 시각  도착 노출  재개 뒤 접지','600초 폐쇄에 대한 관측'],
 ['어떤 개선이 효과적인가','같은 시드의 예약 A/B  기하 분리 A/B','효과와 비용 및 후속 검증 조건']
],[1.9,2.45,2.65])
h('서로 다른 시험 층위의 연결')
p('예약 모형 P0는 자원의 시간 슬롯을 배정하여 시설 구상의 병목을 찾는다. 실제 동역학 시험은 현재 AeroDT의 운항 엔진, 조종기, 버티포트 운영자와 지상 관제를 조립하여 저장 항로를 비행한다. 두 시험은 질문과 정책이 다르므로, P0의 시간당 처리량을 현재 운항 엔진의 실비행 용량으로 옮겨 적지 않았다.')
p('NASA의 처리량 연구는 개별 자원과 항로 구조의 병목을 함께 추정하고, 스케줄링과 분리 서비스 상호운용 연구는 두 기능이 작동하더라도 분리 저하가 발생하는 조건을 평가한다. 본 보고서는 이 관점을 참고하여 처리량, 지연, 분리를 따로 측정했다. [S1, S2]')

for region,title in [('seoul','3 서울권 운용 환경'),('ulsan','3 울산권 운용 환경')]:
    page(title)
    if region=='seoul':p('수도권 그룹의 저장 시설은 18곳이다. 서울 운항 시험은 여의도 VP001과 잠실 VP002를 잇는 기존 항로망을 사용했다. 인천·경기 시설은 환경 목록에 포함하되 이번 native 운항 시험의 비행 범위에는 포함하지 않았다.')
    else:p('울산권은 울산 실증 3곳과 울산 그룹 7곳으로 구성된다. 실제 동역학 시험은 중구 우정혁신도시 VP024와 태화강역 VP021 사이의 저장 항로를 사용했다. 전체 울산망의 종일 운항 완료를 의미하지 않는다.')
    fig('network_'+region,height_max=4.4)
    ids=['VP001','VP002'] if region=='seoul' else ['VP024','VP021']
    table(['시설','위도 °N','경도 °E','FATO 및 GATE'],[[x['id']+' '+x['name'],x['latitude'],x['longitude'],f"{x['fatos']} / {x['gates']}"] for x in PORTS if x['id'] in ids],[2.4,1.35,1.35,1.9])
    p('위경도는 저장 설계에서 추출한 값이다. 지도는 계획 항로의 연결 구조를 보여주며 공역 사용 승인, 장애물 회피 또는 확정 도로명주소를 표시하지 않는다.',size=10)

for region,ids in [('서울',['VP001','VP002']),('울산',['VP024','VP021'])]:
    page('3 '+region+' 시험 시설의 형태와 배치')
    p('좌측은 기존 설계 보고서에서 실제 Cesium 모델을 흰 배경으로 렌더링한 그림이고, 우측은 같은 설계의 평면 배치다. 현재 입력과 좌표·방향·FATO·GATE 및 배치 형상이 같은지 확인한 뒤 재사용했다.')
    for pid in ids:
        pp=next(x for x in FROZEN['ports'] if x['id']==pid)
        fig('facility_'+pid,f"{pid} {pp['name']}. 플랫폼 높이 {pp['platform_height_m']:g} m, 방향 {pp['heading_deg']:g}°, FATO 4개와 GATE 8개. F1·F3은 이륙, F2·F4는 착륙 역할이다.",height_max=2.6)
    p('시설 형상은 운용 환경을 이해하기 위한 모델이다. 실제 부지의 건축·구조·소방·장애물·다운워시 설계 적합성을 검증한 도면으로 사용하지 않는다.',size=10)

page('4 저장된 수요와 실행된 시험의 관계')
p('보존된 울산 운항 계획에는 80대, 1,141편이 있다. 좌석 등급별 계획은 4석 510편, 6석 397편, 8석 234편이다. 시간대별 출발과 시설 간 편중을 확인하기 위한 수요 자료이며 본 보고서에서 모두 비행시킨 실적은 아니다.')
fig('planned_demand',height_max=4.2)
h('실제 동역학 시험으로 연결한 방법')
p('전체 일정을 그대로 장시간 실행하기 전에, 양쪽 시설에서 각각 4대가 출발하는 8편 묶음을 사용했다. 기체 조합, 계획 출발 간격, 폐쇄 조건을 반복 가능하게 바꾸어 병목과 절차를 분리 관측했다. 따라서 1,141편 계획의 수용 가능성을 입증하려면 이후 전일 시나리오와 다중 시설 동시 운항 시험을 추가해야 한다.')

page('4 시설 간 수요 편중')
fig('planned_od',height_max=4.8)
p('동일한 총수요라도 특정 출발지·도착지 또는 접근 방향으로 집중되면 일부 자원이 먼저 포화될 수 있다. 이 때문에 예약 모형의 개선안은 균형 수요뿐 아니라 한 방향 80% 집중, 회전시간 변동 조건에서도 비교했다.')
p('다만 원래 울산 계획의 OD 수요와 단일 버티포트 예약 모형의 방향 확률은 서로 다른 입력이다. 원래 계획의 실제 네트워크 수용성을 판정한 것처럼 결합하지 않았으며, 편중에 대한 취약성을 확인하는 민감도 근거로 사용했다.')

page('5 모델과 운용 정책')
table(['항목','시험 설정','해석'],[
 ['비행 동역학','FastPhysics와 SimpleFlight','native 실제 상태 적분과 제어'],
 ['기체 조합','쿼드 틸트로터 4대와 전방 틸트 계열 4대','모두 1,600 kg 계열 개발 모델'],
 ['순항 목표','130 kt','짧은 항로에서 항상 도달하는 속도는 아님'],
 ['지상 이동','출발 2.6 kt  도착 3.0 kt','지상 계획 이동과 자원 통제'],
 ['승강 프로파일','상승 500 fpm  착륙 300 fpm','설정 프로파일이며 실제 순간 속도와 구분'],
 ['진입 간격','150 s  FATO별 진입 관리','정책 설정값'],
 ['종말구간 분리','수평 120 m  수직 45 m','정책값과 연구 점검값  승인 기준 아님'],
 ['최종 도착 권한','최종 구간 보호와 FATO 점유 검사','예약 승인과 접지 권한을 구분'],
 ['도착 GATE','접지 뒤 배정','P0의 방문 사전 예약과 다름'],
 ['환경','명목 설정  지면 기준 모델','실측 지형 및 기상 외란 시험 아님']
],[1.4,2.8,2.8])
p('저장 항로에는 AGL 고도 표기가 있으나 이번 실행과 그림의 지면 기준은 실측 DEM에 따라 보정한 운용 고도와 다르다. 건물과 지형에 대한 여유 고도를 추론하지 않는다. 외형의 기종 이름도 제작사의 공인 성능 자료를 대체하지 않는다.')
p('현재 기본 정책은 다른 FATO 사이와 이착륙 혼합 동작 사이의 분리를 가정한다. 비교 조건에서는 두 가정을 모두 꺼서 기하 분리 검사를 적용했다. 이는 두 설정을 함께 바꾼 민감도 비교이며, 어느 한 설정의 독립 효과나 현장 적용 완료를 뜻하지 않는다.')

page('6 예약 모형의 배치와 공통 가정')
fig('reservation_layouts','기존 예약 모형의 6개 기본 배치. 집중 독립경로형은 공유 공역·지상 병목을 없애고 12개 주기장을 공동 배정하는 일곱 번째 비교안이다. 실제 서울·울산 시설의 3D 모델과 별개의 개념 자원 그래프다. [L1]',height_max=3.7)
table(['항목','공통 설정'],[['시설 자원','FATO 4개  주기장 12개  입출구 4개'],['점유 및 회전','공역 60초  FATO 75초  주기장 회전 600초'],['지상 경로','전용 경로 30초  공통 유도로 45초\n순환형은 30초 구간 2개'],['수요','8시간 지수분포 방문 도착  방문당 도착과 출발 1회씩'],['평가 창','2~6시간 처리량과 같은 시간에 요청한 방문 지연'],['정책 P0','같은 FATO와 섹터로 재출발  확정 예약은 이동하지 않음']],[1.35,5.65],9.5)
p('시간은 연구자 가정이다. 현재 native 시설은 FATO 4개·GATE 8개이며 접지 뒤 GATE를 배정하므로, 예약 모형의 자원 수와 정책을 동일한 구현으로 보지 않는다. 방문의 입장 전 대기는 출발지 등 상류에서 기다리는 추상 상태이며 실제 공중 체공을 계산하지 않는다.',size=10)

page('6 반복 시험 설계')
table(['시험군','조건과 반복','규모'],[
 ['기존 예약 분석','7개 배치  입출구 1·2·4·8개  수요 및 민감도','4,640회'],
 ['추가 서비스 수준','7개 배치  수요 15·30·45·60·75·90  시드 20개','840회'],
 ['추가 운영 대안','4개 대안  3수요  3분포  시드 20개  중복 제외','640회 추가'],
 ['native 기본','2지역  3출발 간격  4조건  시드 3개','72회'],
 ['접근 시 폐쇄 보완','서울  3출발 간격  2폐쇄 조건  시드 3개','18회'],
 ['자동 회귀 확인','절차 85개와 native 임무 7개','92개']
],[1.45,4.35,1.2])
p('예약 시드는 2001~2020을 사용했다. 기존 시드 1001~1020의 결과에 단순히 반복 횟수를 보태 표본을 혼합하지 않았다. 개선안은 같은 시드의 수요를 사용하여 차이를 쌍으로 비교했다. 기본 구성과 동일한 운영 대안 80회는 한 번만 실행하여 추가 고유 계산 수는 1,480회다.')
p('실제 동역학 시험은 시드 2001~2003의 0~15초 출발 시각 흔들림을 사용한다. 각 출발지의 계획 간격은 240초, 120초, 30초이며, 모두 4대씩 유한하게 출발한다. 이 간격은 이번 시험 안에서 상대적 집중도를 정의한 값이다. 지속적인 시간당 편수나 공식적인 중밀도·고밀도 등급으로 환산하지 않는다.')
p('각 시나리오는 06:30부터 최대 3,600초를 관측하고 8편이 모두 완료되면 조기에 끝낸다. 표본 통계는 1초, 재생용 위치 기록은 5초 간격이다. 비행 엔진 내부의 4 ms 적분 순서는 그대로 유지했다.')

page('6 평가 지표와 통계 해석')
table(['지표','산출 방식','주의점'],[
 ['예약 처리량','2~6시간 관측 창의 이착륙 횟수 ÷ 4시간','이륙과 착륙을 각각 1회로 집계'],
 ['예약 도착 지연 p95','요청이 2~6시간에 속한 방문의 지연 95백분위','관측 창 밖에 처리된 방문도 포함'],
 ['연구 서비스 목표','반복별 p95 평균의 95% CI 상단 ≤ 5분\n평균 진입 전 대기 증가 ≤ 방문 1건/시간','연구자 선택 목표이며 법정 기준 아님'],
 ['native 출발 지연','실제 off_block 사건 시각 − 요청 시각','첫 항공기 배정 시각을 대신 쓰지 않음'],
 ['완료와 접지','in_block과 touchdown 사건을 별도 집계','미완료도 계획 분모에 유지'],
 ['근접 기체 쌍초','엔진의 airborne 상태인 두 기체가 수평 120 m 미만\n동시에 수직 45 m 미만인 1초 표본 수','한 시각의 여러 쌍을 각각 집계'],
 ['표본 최소 3차원 거리','공중 기체 쌍의 1초 표본 중 최솟값','연속시간 최소 거리와 다름'],
 ['절차 불일치','중복 최종 권한  권한 없는 접지\n접지 전 GATE 배정  폐쇄 자원 접지','검사 정의와 관측 해상도에 한정']
],[1.45,3.5,2.05],9.3)
p('예약 그래프의 오차 막대는 독립 시드 20개의 평균에 대한 95% t 신뢰구간이다. 지연 p95 자체의 신뢰구간이나 전체 승객 지연의 분포가 아니다. 쌍 비교는 시드별 개선안과 기준안 차이의 평균 및 신뢰구간을 사용했다.')
p('유한 관측 창에는 앞서 도착한 방문의 출발이 들어올 수 있어 관측 처리량이 명목 요청률보다 약간 높을 수 있다. 이를 무한시간의 지속 가능 용량으로 해석하지 않는다.',size=10)
p('native 그래프는 반복 3회의 평균과 최솟값·최댓값을 표시한다. 세 반복으로 드문 고장의 확률을 추정하지 않는다. 1시간 안에 끝나지 않은 운항은 오른쪽 검열로 기록하고, 완료 편만으로 평균을 계산할 경우 그 분모를 함께 확인한다.')

page('7 처리량과 지연이 보여주는 서로 다른 한계')
fig('capacity_and_delay',height_max=4.7)
p('기존 4개 입출구·수요 180회/시간 조건의 평균 처리량은 집중 공통 50.7, 4갈래 114.1, 집중 독립 129.1회/시간이었다. 배치를 분산하고 공유 병목을 줄이면 관측 처리량은 늘었지만, 포화 부근에서 지연이 급격히 커지는 문제는 별도로 남았다. [L1]')
p('위 그림에서 기존 처리량 곡선과 추가 지연 시험을 구분하여 읽어야 한다. 예컨대 기존 수요 90회/시간의 반복별 도착 지연 p95 평균은 집중 공통 278.1분, 4갈래 26.6분, 집중 독립 5.1분이었다. 서로 다른 수요의 처리량과 지연을 한 조건의 결과처럼 묶지 않았다.')
p('운용 상한은 최대 처리량 한 개로 정하기보다, 대기 목표를 만족하는 범위와 실패 시 복구 여유를 함께 설정해야 한다. 아래의 세분화 시험은 이 서비스 범위를 좁혀 찾기 위한 결과다.')

page('7 지연 목표를 만족한 수요 구간')
fig('service_screen',height_max=4.4)
rows=[]
for layout,label in LAYOUT.items():
    part=[r for r in RES if r['group']=='service_screen' and r['label']==layout]
    passed=[num(r,'demand_mov_h') for r in part if r['service_screen_pass']=='True']
    rows.append([label,fmt(max(passed),0) if passed else '없음','15회/시간 간격의 시험점'])
table(['배치','통과한 최대 시험 수요 회/시간','해석'],rows,[2,2,3])
p('집중 독립형의 통과 시험점이 높지만, 독립 공역·지상 경로와 주기장 공유가 성립한다는 가정이 필요하다. 이 표는 시험한 이산 수요 중 최댓값이며 정확한 임계 용량이 아니다. 통과점과 다음 실패점 사이를 더 촘촘하게 계산하고 운용 변동성을 추가한 뒤 적용 범위를 결정해야 한다.',size=10)

for prof,name in [('balanced','균형 수요'),('direction80','한 방향 집중 수요'),('turn_cv06','회전시간 변동')]:
    page('8 '+name+'에서의 운영 개선 비교')
    fig('interventions_'+prof,height_max=4.5)
    rows=[]
    for code,label in [('base','기준 4갈래'),('stands16','주기장 12→16'),('turn6min','회전 10→6분'),('ideal_shared','집중 독립 및 공유')]:
        q=rr(code+'_'+prof)
        rows.append([label,fmt(num(q,'throughput_mov_h')),fmt(num(q,'p95_arrival_delay_s')/60),fmt(num(q,'origin_backlog_growth_per_h'))])
    table(['대안','처리량 회/시간','도착 p95 분','대기 증가 방문/시간'],rows,[2.5,1.5,1.4,1.6])
    p('표와 그래프는 수요 120회/시간, 각 조건 20회 평균이다. 수요 60·90회/시간의 결과는 별도 CSV에 함께 수록했다.',size=9)
    if prof=='balanced':p('주기장 증설과 회전시간 단축은 도착 지연을 줄였지만 공역·FATO·지상 동선의 공유 병목을 모두 제거하지 못했다. 집중 독립 및 공유 대안은 가장 큰 개선을 보였으나, 그 성과를 실제 부지에 적용하려면 독립 접근과 지상 경로의 성립부터 검증해야 한다.')
    elif prof=='direction80':p('한 방향 80% 집중은 균형 수요와 다른 결과를 만든다. 가지별 자원 배정과 도착 방향이 맞지 않으면 다른 가지에 여유가 있어도 사용할 수 없다. 전체 자원 수의 증가보다 방향 전환, 주기장 재배정, 공유 가능한 동선의 확인이 우선이라는 해석을 뒷받침한다.')
    else:p('회전시간 변동계수 0.6 조건은 모든 방문의 체류시간을 고정하지 않는다. 평균 회전시간만 맞춰 운영 계획을 세우면 일부 긴 점유가 후속 도착을 늦출 수 있다. 개선안은 평균 효과와 함께 반복 간 범위 및 장시간 점유 사례를 확인해야 한다.')

page('8 개선 효과의 쌍 비교')
p('아래 값은 같은 수요 시드의 개선안에서 기준 4갈래를 뺀 차이다. 양의 처리량 차이는 증가, 음의 지연 차이는 단축이다. 동일한 시드를 연결했으므로 서로 다른 수요 표본을 비교하는 잡음을 줄였다.')
rows=[]
for prof,name in [('balanced','균형'),('direction80','한 방향 80%'),('turn_cv06','회전 변동')]:
    for code,label in [('stands16','주기장 증설'),('turn6min','회전 단축'),('ideal_shared','독립 및 공유')]:
        q=next(r for r in PAIR if r['condition']==prof and r['intervention']==code and num(r,'demand_mov_h')==120)
        rows.append([name,label,f"{num(q,'delta_throughput_mov_h'):+.1f} ± {num(q,'delta_throughput_mov_h_ci95'):.1f}",f"{num(q,'delta_p95_arrival_delay_s')/60:+.1f} ± {num(q,'delta_p95_arrival_delay_s_ci95')/60:.1f}"])
table(['수요 조건','개선안','처리량 차이 회/시간','도착 p95 차이 분'],rows,[1.25,1.6,2.05,2.1])
p('표의 ±는 평균 차이에 대한 95% 신뢰구간 반폭이다. 수요 120회/시간, 시드 20쌍을 사용했다. 변동이 큰 지연 지표는 분포 꼬리에 민감하므로 단일 평균만으로 대안을 확정하지 않는다.')
h('실행 전략으로 연결')
p('즉시 가능한 운영 개선은 회전시간의 실측·관리와 방향별 수요 조정이다. 시설 변경은 주기장 수와 공역·지상 병목을 함께 검토해야 한다. 집중 독립 대안의 성과는 독립성이 실제로 성립하는 경우의 비교 상한 성격을 가지므로, 도면과 장애물·다운워시 분석을 먼저 확보한다.')

for region in ('seoul','ulsan'):
    page('9 '+REGION[region]+' 실제 동역학 시험 결과')
    fig('native_performance_'+region,height_max=3.45)
    condition_table(region,['normal','geometry_guard'])
    part=choose(region);nrm=choose(region,'normal')
    p(f"{REGION[region]}의 정상 조건 9회에서는 계획 72편 중 {int(total(nrm,'completed'))}편이 GATE까지 완료하고 {int(total(nrm,'touchdowns'))}편이 접지했다. 표의 출발 p95는 각 실행의 8편에서 산출한 p95를 세 반복 평균한 값이며, 근접 쌍초도 세 반복 평균이다. 조건별 지연과 분리 결과를 함께 읽어야 한다.")

for region in ('seoul','ulsan'):
    page('9 '+REGION[region]+' 비행 궤적과 임무 진행')
    fig('native_tracks_'+region,height_max=3.95)
    fig('mission_timeline_'+region,height_max=3.05)

page('9 공중 근접 구간의 관측')
fig('native_proximity',height_max=3.8)
worst=min(CASES,key=lambda r:num(r,'minimum_sampled_3d_m'))
p(f"90회 중 가장 작은 표본 3차원 거리는 {num(worst,'minimum_sampled_3d_m'):.3f} m이며, {worst['case']}에서 관측되었다. 이는 1초 간격 관측의 최솟값으로, 표본 사이의 연속 궤적에서 더 작은 값이 있을 수 있다.")
p(f"수평 120 m와 수직 45 m가 동시에 미달한 표본은 전체 {S['screen_pair_seconds']:,} 기체 쌍·초, 연속 에피소드 {S['screen_episodes']:,}개였다. 에피소드는 같은 쌍의 연속 표본을 묶은 수이며 사고나 인증 위반 건수가 아니다. 기본 정책의 FATO 독립 가정과 비교한 진단 지표로 사용한다.")
table(['검사','지표의 의미','후속 조치'],[['최소 3차원 거리','기하학적 거리의 표본 최소','고해상도 재생과 상대속도 확인'],['수평 및 수직 동시 미달','연구 기준의 동시 근접','발생 단계와 자원 배정 가정 점검'],['최종 FATO 권한 중복','동일 자원의 권한 상태','서로 다른 FATO 사이 근접과 별도 평가']],[1.8,2.6,2.6])

page('9 최소 거리 사례의 원시 기록 추적')
fig('closest_pair_diagnostic',height_max=3.7)
detail=json.loads((OUT/'native'/(worst['case']+'.json')).read_text(encoding='utf-8'));pair=detail['minimum_pair']
table(['항목','관측 내용'],[['시험',worst['case']],['시각',clock(pair['time_s'])],['기체와 단계',f"{pair['a']}  {pair['phase_a']} / {pair['b']}  {pair['phase_b']}"],['수평과 수직 거리',f"{pair['horizontal_m']:.3f} m / {pair['vertical_m']:.3f} m"],['3차원 거리',f"{pair['distance_m']:.3f} m"],['같은 실행의 완료',f"GATE {worst['completed']}/8  접지 {worst['touchdowns']}/8"]],[1.55,5.45],9.5)
p('기체 중심 위치를 기준으로 계산한 표본이다. 실제 기체 형상 충돌이나 다운워시를 계산한 값은 아니지만, 교통 절차와 대기 경로의 공간 관계를 추가 검증해야 하는 구체적인 근거다. 같은 실행이 나중에 완료되더라도 이 근접 관측을 성공 처리로 지우지 않는다.')
p('후속 재현에서는 해당 시각 전후의 조종 명령, 대기 위치 배정, 경로 재진입, 상대속도와 연속 궤적을 함께 기록한다. 보고서의 표와 그림은 원시 pair_screen.csv에서 직접 추출했다.',size=10)

page('9 근접 비행이 발생한 운항 단계')
fig('screen_phase_pairs',height_max=4.2)
p('근접이 나타난 단계 조합은 대기 경로와 최종 접근, 이륙과 착륙의 공간적 관계를 찾는 단서다. 현재 단계 이름은 조종기와 시나리오의 상태 분류이므로, 단계만으로 원인을 확정하지 않는다. 사건 순서·명령·실제 위치를 같은 시간축에서 확인해야 한다.')
p('집계는 모든 조건을 합친 기체 쌍·초이므로, 특정 조건에서 긴 대기가 발생하면 해당 단계가 크게 보일 수 있다. 단계별 건수를 교통량으로 나눈 발생률이나 서로 독립적인 사건 수로 해석하지 않는다. 비교할 때는 지역·수요 간격·폐쇄 조건을 함께 고정한다.')

page('9 시설 주변 근접 비행의 시각 검토')
fig('cesium_closeup','울산 정상 120초 간격 시드 2001의 06:38:55 관측 재생. A101 착륙과 A204 이륙이 같은 시설 주변에 보인다. 화면은 5초 기록 중 최소 거리 시점에 가까운 표본이며, 정확한 최소 거리 수치 36.026 m는 1초 점검에서 산출했다. 선은 해당 실행의 전체 공중 궤적이다.',height_max=4.7)
p('지도에서 시설 주변의 위치와 진행 방향을 확인하고, 기체별 상태 표로 이착륙 단계가 겹치는지 살펴본다. 정지된 화면만으로 기체 크기나 충돌 여부를 판정하지 않으며, 보고서의 거리 값은 화면 픽셀 측정이 아니라 원시 좌표 계산에서 가져왔다.')
p('FATO별 권한 배정과 기하학적 분리는 서로 다른 검사다. 따라서 시설별 공간을 나누어 보여주는 화면과 시간별 권한·이착륙 기록을 함께 검토해야 한다. 같은 실행의 좌표, 사건과 표본 점검을 자료 묶음에 연결했다.')

page('9 FATO 독립 가정의 민감도')
fig('geometry_tradeoff',height_max=4.25)
rows=[]
for region in ('seoul','ulsan'):
    a=choose(region,'normal');b=choose(region,'geometry_guard')
    rows.append([REGION[region],f"{int(total(a,'completed'))} → {int(total(b,'completed'))}",f"{int(total(a,'screen_pair_seconds'))} → {int(total(b,'screen_pair_seconds'))}",f"{avg(a,'departure_delay_p95_s')/60:.1f} → {avg(b,'departure_delay_p95_s')/60:.1f}"])
table(['지역','GATE 완료 합계','근접 쌍초 합계','출발 p95 평균 분'],rows,[.9,1.8,2,2.3])
p('각 지역의 표는 3간격·3시드, 총 9회의 정상 조건과 기하 분리 적용 조건을 비교한다. 독립 FATO 및 혼합 이착륙의 분리 가정을 함께 해제했으므로 지연 증가와 근접 감소가 함께 나타날 수 있다. 개선안의 채택 여부는 근접 감소만으로 정하지 않고 처리 완료와 대기의 변화까지 검토한다.')
p('이 비교는 연구 조건에서 정책 가정의 영향을 찾는 시험이다. 분리 기준의 타당성, 감시 오차, 통신 지연과 연속 궤적 충돌검사를 추가하기 전에는 실제 운항의 안전한 설정으로 확정하지 않는다.')

page('10 장애 주입 시각에 따른 시험 노출')
fig('closure_recovery_seoul',height_max=3.25)
fig('closure_recovery_ulsan',height_max=3.25)
p('초기 폐쇄는 두 대 이상이 공중에 있을 때 목적지의 F2 또는 전체 FATO를 600초 동안 닫았다. 서울은 긴 비행시간 때문에 첫 접근 요청 전에 복구될 수 있다. 영향이 작다는 결과를 곧바로 높은 회복력으로 해석하지 않고 접근 시 폐쇄 조건을 추가했다.',size=10)

page('10 접근 중 폐쇄와 운항 회복')
fig('approach_closure_seoul',height_max=3.8)
p('서울의 첫 목적지 접근 요청 직후 폐쇄를 시작한 보완 시험은 18회다. 정상 조건과 같은 출발 시드·기체·경로를 유지하고, 폐쇄 시작 시점만 운항 사건에 맞췄다. 이 방법은 실제 도착 수요가 폐쇄와 겹치는지를 확인하기 위한 것이다.')
rows=[]
for cond in ('normal','approach_single_closure','approach_all_closure'):
    r=choose('seoul',cond)
    rows.append([COND[cond],f"{int(total(r,'completed'))}/{len(r)*8}",f"{int(total(r,'touchdowns'))}/{len(r)*8}",fmt(total(r,'observed_hold_total_s')/60),int(total(r,'closed_touchdowns'))])
table(['조건','GATE 완료','접지','관측 대기 기체분','폐쇄 접지'],rows,[2.05,1,1,1.7,1.25])
p('대기 기체분은 각 기체가 대기 상태로 관측된 1초 표본의 합이다. 시스템이 기록한 PSU 허가 대기시간과 정의가 다르다. 폐쇄 중 접지 검사는 해당 시설의 폐쇄 FATO를 대상으로 하며, 복구 뒤 첫 접지까지의 시간과 미완료 편의 최종 상태는 자료 CSV에 함께 남겼다.',size=10)

page('10 폐쇄 대응 중 근접 성능의 변화')
fig('approach_closure_risk',height_max=3.7)
rows=[]
for cond in ('normal','single_closure','all_closure','approach_single_closure','approach_all_closure'):
    r=choose('seoul',cond)
    rows.append([COND[cond],len(r),f"{int(total(r,'completed'))}/{len(r)*8}",fmt(avg(r,'screen_pair_seconds')),fmt(min(num(q,'minimum_sampled_3d_m') for q in r),2)])
table(['서울 조건','반복','GATE 완료','평균 근접 쌍초','최소 거리 m'],rows,[1.85,.65,1.25,1.75,1.5],9.3)
p('접근 시 전면 폐쇄의 1시간 GATE 완료는 계획 간격 30초와 240초에서 매회 7/8편, 120초에서는 매회 4/8편이었다. 출발 간격만으로 위험 순위를 정할 수 없으며 접근·대기 시점의 겹침을 확인해야 한다. 복구 뒤 접지가 다시 시작되어도 대기 체적의 근접 문제는 남을 수 있다.')
p('이번 결과는 폐쇄 대응이 실제로 작동하는지 점검한 근거와 현재의 취약 조건을 함께 보여준다. 운영 확대 전에는 해당 입력을 고정하여 대기 경로 간격, 재진입 순서, FATO 독립 가정과 연속 상대 궤적을 재검증해야 한다. 폐쇄 중 접지 0건만으로 회복력과 분리 성능을 모두 충족했다고 판단하지 않는다.',size=10)

page('10 관측 종료 시 미완료 편의 해석')
unfinished=[r for r in FLIGHTS if r['status']!='completed']
counts=Counter((REGION[r['region']],r.get('final_phase') or '미상') for r in unfinished)
p(f"계획 720편 중 {len(unfinished)}편이 1시간 관측 종료 때 GATE 완료 사건을 갖지 않았다. 종료 시 비행 단계별 분포는 다음과 같다. 접지했지만 GATE 이동 중인 경우와 아직 공중에 있는 경우를 구분해야 복구 지연의 위치를 찾을 수 있다.")
table(['지역','종료 단계','편수'],[[a,b,n] for (a,b),n in sorted(counts.items())],[1.4,3.8,1.8])
p('오른쪽 검열은 완료 시간이 관측 끝보다 길다는 뜻이다. 해당 편을 실패 또는 완료로 임의 분류하지 않았으며, 완료 편만으로 산출한 block 시간 평균은 선택 편향을 가질 수 있다. 본문의 완료율 분모는 모든 계획 편수를 유지했다.')
h('후속 장시간 시험의 구체적 설계')
p('같은 초기 조건으로 관측 시간을 2시간 이상으로 늘려 미완료 편이 끝나는지 확인한다. 이때 현재 1시간 결과를 덮어쓰지 않고 공통 1시간 완료율과 최종 완료 시간을 함께 보고한다. 폐쇄가 해제된 뒤에도 남는 대기의 위치를 FATO·지상 경로·GATE·조종기 단계별로 분해한다.')
p('전일 1,141편 시험은 장시간 단일 실행과 20개 이상의 변동 시드로 진행하고, 운영시간 종료 후 미처리 수요를 모두 배출하는 기간을 둔다. 수요 누락·취소·전환 목적지까지 분모에 포함하는 것이 최종 수용성 판단의 전제다.')

page('11 운용 주체별 절차 적합성')
p('주체 구분은 운항자, 교통관리서비스 제공자, 조종사 역할, 버티포트 운영자, 운항지원정보 제공자의 책임을 참고했다. 이번 평가는 소프트웨어 역할과 메시지·사건의 일관성에 한정하며, 실제 업무자 숙련도나 인지 부하를 측정한 평가는 아니다. [S4]')
table(['운용 주체','현재 시험에서 확인한 기능','추가로 확인할 사항'],[
 ['운항자','계획 입력  출발 요청  완료 집계','승객·회전·회항·종일 운항 관리'],
 ['PSU','출도착 순서  FATO 배정  최종 권한\n접지 뒤 GATE 배정','전체 공역 분리  고해상도 감시 오차'],
 ['조종사 역할','경로 비행  접근 요청  대기\n최종 접근과 접지 보고','사람 개입  명령 이해도  비정상 절차'],
 ['버티포트 운영자','시설 자원 상태와 폐쇄·재개','현장 점검  소방·구조  탑승객 동선'],
 ['지상 관제','택시 경로와 GATE 이동 조정','실기체 회전반경과 다운워시'],
 ['운항지원정보 제공자','이번 시험은 별도 성능 미측정','기상·장애물·항행정보 신선도']
],[1.3,3.05,2.65])
p('NASA와 Joby의 관제사 참여 연구는 초기 운용과 회랑을 포함한 중기 운용을 비교하고 관제사의 관점에서 실행 가능성을 평가했다. 따라서 이번 자동화 시험을 바탕으로 실제 참여자의 업무 수행 시간, 상황 인지, 절차 준수와 부하를 추가 측정하는 단계가 필요하다. [S3]')

page('11 권한과 사건 순서 검증')
table(['검사 항목','관측 결과','검사 방식'],[
 ['동일 최종 FATO 권한 중복',S['duplicate_final_owner_samples'],'1초 표본의 권한 상태 검사'],
 ['최종 권한 없이 접지',S['touchdown_without_authority'],'접지보다 앞선 권한 사건 존재 검사'],
 ['접지 전 도착 GATE 배정',S['gate_order_bad'],'같은 편의 접지와 GATE 사건 시각 비교'],
 ['폐쇄된 FATO의 접지',S['closed_touchdowns'],'폐쇄 구간과 시설·FATO·접지 시각 비교'],
 ['자동 절차 회귀시험','85개 통과','메시지 계약  순서  배정  시나리오 회귀'],
 ['native 임무 회귀시험','6개 통과  1개 실패','도착 권한  모서리 항로  용량  동시 운항']
],[2.05,1.25,3.7])
p('검사 항목의 0은 이번 자료와 해상도에서 해당 불일치가 검출되지 않았다는 의미다. 1초 사이의 순간 중복, 권한 철회 이후 상태, 메시지 유실 또는 실제 통신 장애까지 포괄하는 보증은 아니다. 특히 서로 다른 FATO의 권한이 유효해도 두 기체가 공간적으로 가까워질 수 있다.')
h('정상 순서의 실제 사건 사례')
orders=read('procedure_event_order.csv');q=next(r for r in orders if r['case']=='ulsan_120_normal_2001' and r['flight_id']=='T101')
table(['사건','시뮬레이션 시각'],[['접근 요청',clock(q['arrival_request_s'])],['최종 도착 권한',clock(q['authorization_s'])],['접지',clock(q['touchdown_s'])],['도착 GATE 배정',clock(q['gate_assignment_s'])]],[4.2,2.8])
p('시각은 초 단위로 반올림하여 표시했다. 원자료에는 0.2초 수준의 사건 시각을 보존한다. 이 편은 접지 뒤에 도착 GATE를 배정받았으며 같은 시설 주변 근접 비행의 추가 분석 대상이기도 하다.',size=10)

page('11 거리 회귀시험 실패의 의미')
p('별도 4대 동시 운항 시험에서 최소 거리 12.444760 m가 관측되어 내부 조건인 30 m 초과를 만족하지 못했다. 시험은 네 편의 완료와 자원 해제를 확인한 뒤 거리 조건에서 실패했다. 완료 성공과 분리 성능의 미달이 동시에 존재하는 사례다.',bold=True)
table(['항목','확인 내용'],[
 ['시험','test_four_shared_fatos_complete_native_flights_with_frozen_routes_and_observed_release'],
 ['입력 성격','공유 FATO 4대 시험 fixture와 고정 경로'],
 ['실행 모델','현재 쿼드 1,600 kg native DLL을 명시하여 실행'],
 ['거리 결과','최소 12.444760421638442 m  내부 요구 > 30 m'],
 ['다른 절차 결과','4편 완료 및 자원 해제 확인 후 거리 assert 실패'],
 ['전체 회귀 결과','절차 85개 통과  native 6개 통과 및 1개 실패']
],[1.4,5.6],9.6)
p('이 실패는 이번 보고서 작성 코드가 운항 엔진을 변경하여 발생했다는 뜻이 아니다. 기존 시험을 현재 모델로 실행한 결과이며, 기체 모델·경로·교통 정책의 조합에 대해 재현 가능한 미해결 근거로 남겼다.')
h('개선 완료의 확인 조건')
p('먼저 동일 fixture와 동일 DLL에서 원래 실패를 반복 재현하고 시간·기체쌍·단계·상대속도를 보강 기록한다. 이후 실제 원인에 맞는 최소 변경을 적용하고 같은 fixture에서 내부 거리 조건, 4편 완료, 권한 및 자원 해제가 모두 유지되는지 확인한다. 기준값을 낮추거나 실패 편을 제외하는 방법으로 통과 처리하지 않는다.')

page('12 실제 Web 재생과 시각 증거')
fig('cesium_seoul','서울 정상 120초 간격 시드 2001의 06:37:10 실제 관측 상태. CesiumJS에서 저장된 5초 위치를 재생했다. 기체 표식은 위치 식별용이며 실제 기체 크기를 나타내지 않는다. 배경 지형·위성영상·장애물은 적용하지 않았다.',height_max=4.5)
p('보고서용 읽기 전용 재생 화면에서 서울과 울산 항로, 공중 기체 수, 기체별 단계와 고도, 최소 거리 근처 화면을 확인했다. 화면의 원시 run_id를 통해 통계 표와 같은 실행인지 확인할 수 있다. 계획선을 실측처럼 표시하지 않고 실행 중 기록한 좌표를 사용했다.')
p('현재 운영 서버에 새 시나리오를 주입하지 않았으며, 별도 loopback 포트의 자료 재생 화면에서 확인했다. 시각 재생은 로그의 위치·단계 연결을 검토한 증거이며 전체 운영 대시보드 기능 시험이나 기체 형상 충돌검사를 대신하지 않는다.')

page('12 운용 반영을 위한 개선 우선순위')
table(['순서','실행할 작업','완료를 판단할 증거'],[
 ['1','근접 비행과 4대 거리 실패의 원인 분석','같은 입력에서 재현  고해상도 기체쌍 기록\n수정 뒤 원래 거리·완료·자원 시험 모두 통과'],
 ['2','FATO 독립 가정과 실제 기하 연결','시설별 이착륙 체적과 대기 경로 검토\n분리와 지연을 함께 만족하는 조건 정의'],
 ['3','대기 목표에 따른 수요 제한 설정','세분화된 수요 시험  회전시간 실측 분포\n지연 p95 및 적체 성장 목표 충족'],
 ['4','폐쇄 대응과 장시간 실행 확대','접근 중 폐쇄  복구 후 전체 배출\n다중 시설 및 전일 1,141편 완료 분석'],
 ['5','업무자 참여 및 외부 정보 연동 시험','절차 준수  응답시간  업무부하\n정보 지연·유실·기상·장애물 평가']
],[.55,2.9,3.55])
p('즉시 운용 가정으로 반영할 항목은 수요 상한의 보수적 관리, 방향 편중 모니터링, 회전시간의 실제 분포 수집이다. 시설 증설은 단독 해법으로 확정하지 않고 공역과 지상 경로 병목을 함께 확인한 뒤 결정한다.')
p('정책 변경은 실험 설정으로 먼저 비교하고, 현재 사용자 운용 환경에 적용하기 전에 같은 시나리오와 회귀시험을 통과해야 한다. 보고서 작성 과정에서는 운항 엔진과 원본 설계·정책·모델 파라미터를 수정하지 않았다.')

page('12 후속 시험을 위한 구체적 평가표')
table(['시험','변경할 조건','제시할 결과'],[
 ['수요 경계 세분화','통과점과 실패점 사이 5회/시간 단위\n각 조건 최소 20개 시드','지연 목표 통과 범위  평균과 신뢰구간'],
 ['실행 시간 확대','동일 90조건의 2시간 이상 관측\n종료 뒤 미처리 수요 배출','완료시간 분포  공통 1시간 비교'],
 ['고밀도 네트워크','울산 10시설과 수도권 확장\n저장 1,141편 및 변동 시드','시설별 적체  네트워크 완료율  전파 지연'],
 ['폐쇄와 대체 운용','최종 접근 전  접근 중  접지 직전\n단일 FATO와 전체 시설','노출 편수  전환 성공  복구 후 잔여 대기'],
 ['정보 불확실성','위치 오차  ETA 오차  메시지 지연·유실','권한 일관성  근접 연속시간  재요청'],
 ['사람의 절차 적합성','관제사  조종사  운영자 참여\n정상과 비정상 시나리오','절차 누락  수행시간  업무부하  수용성'],
 ['운용 환경 현실화','실측 지형·장애물  바람  강수\n에너지 및 열 관리','경로 여유  임무 완료  비상 여유']
],[1.45,2.75,2.8],9.2)
p('표는 이번에 실행한 결과가 아니라 다음 단계의 시험 계획이다. 승인된 법적·운용 기준은 적용 대상과 운용 개념에 맞춰 별도로 확정해야 한다. 본 보고서의 5분 지연 목표와 120 m·45 m 점검값을 승인 기준으로 전환하지 않는다.')

page('13 한계와 결과 사용 조건')
h('모형이 담고 있는 것과 남은 것')
p('예약 모형은 고정 시간 슬롯, 방문별 도착·주기·출발 예약과 공유 자원 그래프를 사용한다. 기체 동역학, 네트워크 모든 OD의 동시 운항, 기상·장애물·다운워시는 계산하지 않는다. 집중 독립 및 공유 대안은 해당 자원 독립성이 확보된다는 가정의 비교안이다.')
p('실제 동역학 시험은 기존 항로와 현재 비행 모델을 사용했지만 지역당 두 시설·8대·유한 출발 묶음으로 제한했다. 세 시드와 1시간 관측은 드문 고장 확률이나 종일 지속 가능성을 추정하기에 부족하다. 정상 조건의 높은 완료율도 전체 운용 성능으로 일반화하지 않는다.')
h('측정상의 제한')
p('공중 분리는 1초 표본으로 진단했고 재생은 5초 기록을 사용한다. 접지 권한의 존재와 중복 점검은 메시지 전달·철회·정보 신선도 전체를 검증한 것이 아니다. 실제 지상 택시 성능, 승객 처리, 충전·수소·배터리 열 관리 또한 이번 평가지표의 범위 밖이다.')
h('실제 운용 적용의 경계')
p('시설 좌표와 형상은 저장 설계의 복사본이다. 도로명·지번 주소를 확정하지 않았으며 실제 부지 소유·사용 승인이나 법적 공역 적합성을 검토하지 않았다. 사람의 업무 적합성은 참여 시험을 수행한 뒤 별도 결과로 추가해야 한다.')
p('따라서 본 보고서는 운용 환경 설정의 설명, 설계 대안의 상대 비교, 절차 개선과 다음 시험의 근거로 사용한다. 실증 확대 전에는 거리 실패와 근접 원인을 해소하고, 현실 환경과 업무자 참여 검증을 추가하는 것이 필요하다.',bold=True)

page('14 참고 문헌과 내부 근거')
sources=[
 ('S1','Lee 등 2023  Estimating Throughput for Urban Air Mobility Operations','https://ntrs.nasa.gov/citations/20230006334','개별 자원과 항로 구조의 처리량 병목 평가'),
 ('S2','Moolchandani 등 2021  Simulation Study for Interoperability of Urban Air Mobility Scheduling and Separation Services in Ideal Conditions','https://ntrs.nasa.gov/citations/20210017726','스케줄링과 분리 서비스 동시 운용에서도 발생 가능한 성능 저하'),
 ('S3','Verma 등 2024  Evaluation of Initial and Midterm Air Traffic Procedures for Urban Air Mobility Operations  NASA TM 20240012776','https://ntrs.nasa.gov/citations/20240012776','초기 및 회랑 기반 중기 운용의 관제사 참여 평가'),
 ('S4','항공정보포털 UAM 용어정의','https://www.airportal.go.kr/airplane/uamDefine.do','운항자  PSU  버티포트 운영자  전략 및 전술 분리의 역할 구분')]
for sid,title,url,use in sources:
    p(f'[{sid}] {title}',bold=True,size=10)
    p(url,size=9);p('사용 범위  '+use,size=9.5)
p('외부 자료 열람일은 2026년 10월 7일이다. 외부 연구의 수치를 이번 AeroDT 실험 결과로 사용하지 않았으며 평가 관점과 역할 구분의 근거로 활용했다.',size=10)
h('내부 근거 자료')
for text in [
 '[L1] vertiport_capacity_report_20261007.docx 및 원본 CSV. 26쪽 기존 개념설계 분석과 4,640회 예약 시험.',
 '[L2] 보존 운용 실행 20261007T083100Z-338f55fb. 설정·정책·1,141편 계획의 출처.',
 '[L3] 20261007_waypoint_capture.md 및 20261007_vehicle_model_bindings.md. 실제 항로 비행과 현재 기체 모델 범위.',
 '[L4] 20261007_nonblocking_entry_eta.md. ETA 초기화 개선 및 앞선 제한된 폐쇄 비행 근거.',
 '[L5] 이번 90회 native 원시 사건과 1,480회 예약 계산. 실행별 run_id와 파일 해시는 자료 묶음에 포함.']:
    p(text,size=9.5)

page('부록 1 전체 시설 좌표 서울권')
p('저장된 수도권 그룹 18곳이다. 명칭은 설계의 시설명이며 확정 주소가 아니다. 위도·경도는 소수 6자리까지 표시했다.',size=10)
table(['ID','시설명','위도 °N','경도 °E','FATO\nGATE'],[[r['id'],r['name'],f"{num(r,'latitude'):.6f}",f"{num(r,'longitude'):.6f}",f"{r['fatos']} / {r['gates']}"] for r in PORTS if r['group']=='수도권'],[.72,2.48,1.3,1.3,1.2],9.3)

page('부록 1 전체 시설 좌표 울산권')
table(['ID','시설명','그룹','위도 °N','경도 °E'],[[r['id'],r['name'],r['group'],f"{num(r,'latitude'):.6f}",f"{num(r,'longitude'):.6f}"] for r in PORTS if r['group']!='수도권'],[.7,2.55,1.05,1.3,1.4],9.3)
p('울산 실증과 울산 그룹을 구분하여 원본 설계의 분류를 유지했다. 이번 native 시험 시설은 VP024와 VP021이며 나머지 시설은 설정 목록과 계획 항로의 문맥 자료다.')
h('좌표 자료의 사용 방법')
p('좌표 CSV는 UTF-8 BOM으로 저장하여 한국어 Excel 환경에서 명칭을 읽을 수 있게 했다. 위도는 북위, 경도는 동경의 십진도이며 원본 고도 기준은 항로 지점의 altitude_reference 필드를 확인한다. 실제 지도·지형에 중첩할 때는 좌표 및 수직 기준을 함께 검토한다.')
p('확정 주소가 필요한 경우에는 시설 중심 좌표에 대응하는 지번·도로명주소와 부지 경계를 공인 자료로 별도 확인해야 한다. 현재 설계의 시설명이나 행정구역 수준 참고값을 확정 주소로 바꾸어 적지 않았다.')

for region in ('seoul','ulsan'):
    part=choose(region)
    for start in range(0,len(part),18):
        group=part[start:start+18];page('부록 2 '+REGION[region]+' 개별 시험 결과 '+str(start//18+1))
        p('각 행은 계획 8편의 실행 1회다. G는 GATE 완료, T는 접지, 거리와 근접은 공중 기체의 1초 표본이다. 시드는 2001~2003이다. 조건 코드 N 정상, S 초기 단일 폐쇄, A 초기 전면 폐쇄, G 기하 분리, PS 접근 단일 폐쇄, PA 접근 전면 폐쇄.',size=9.5)
        codes={'normal':'N','single_closure':'S','all_closure':'A','geometry_guard':'G','approach_single_closure':'PS','approach_all_closure':'PA'}
        table(['간격\n초','조건','시드','G / T','출발\np95 분','최소\n거리 m','근접\n쌍초'],[[r['interval_s'],codes[r['condition']],r['seed'],f"{r['completed']} / {r['touchdowns']}",fmt(num(r,'departure_delay_p95_s')/60),fmt(num(r,'minimum_sampled_3d_m')),r['screen_pair_seconds']] for r in group],[.65,.65,.8,.85,1.25,1.3,1.5],9.3)

page('부록 3 재현 방법과 자료 구성')
p('보고서의 모든 신규 실험 코드는 project_support/uam_traffic_evaluation에 두었다. 입력 복사본과 SHA256을 먼저 고정했고 각 실행은 data의 RunLogger를 사용했다. 원시 실행 폴더의 manifest와 events.jsonl을 통해 설정과 사건을 추적할 수 있다.')
table(['자료','내용'],[
 ['inputs','시설  항로  운용 계획  정책 복사본  해시'],
 ['reservation','1,480회 개별 결과  그룹 연결  모형 자체 검증'],
 ['native','90회 개별 실행 요약과 run_id'],
 ['tables','좌표  수요  반복 통계  쌍 비교  개별 비행  절차 순서'],
 ['figures','본문 PNG와 편집용 SVG  실제 모델 및 Web 화면'],
 ['function_checks','92개 회귀시험 상태와 원본 결과'],
 ['reproduction','수집  시험  분석  그림  문서 생성 코드'],
 ['run_evidence','90회 원시 사건과 1초 지표  실행 설정 및 경로']
],[1.55,5.45])
h('대표 실행 순서')
for line in ['collect_inputs.py  →  입력과 출처 고정','reservation_study.py  →  예약 모형 계산',
             'native_study.py --workers 4  →  기본 72조건',
             'native_study.py --approach-closure --workers 2  →  보완 18조건',
             'verify_functions.py  →  절차 및 native 회귀 확인',
             'analyze_study.py  →  사건 기반 지표와 CSV',
             'plot_study.py  →  그래프 원본',
             'build_report.py  →  Word 작성과 별도 렌더 검수']:
    para=p(line,size=9.5);para.paragraph_format.space_after=Pt(2)
p('재현 시 현재 파일을 덮어쓰지 않도록 별도 출력 경로와 동일한 입력·모델 버전을 사용한다. native 재실행은 Windows DLL과 저장소 실행 환경을 필요로 하며 Word 문서 작성은 번들 문서 런타임을 사용했다. 자료 묶음의 실행 환경 설명과 manifest를 먼저 확인한다.',size=10)

doc.save(DEST)
(OUT/('qa/draft_structure.json' if DRAFT else 'report_structure.json')).write_text(json.dumps({'document':str(DEST),'planned_pages':pages,'figures':fig_n,'tables':table_n,'native_cases':len(CASES)},ensure_ascii=False,indent=2),encoding='utf-8')
(OUT/'sources.json').write_text(json.dumps([{'id':a,'title':b,'url':c,'use':d,'accessed':'2026-10-07'} for a,b,c,d in sources],ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'output':str(DEST),'intended_pages':len(pages),'figures':fig_n,'tables':table_n},ensure_ascii=False))
