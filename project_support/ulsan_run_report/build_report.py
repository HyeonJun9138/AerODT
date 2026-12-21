"""Create the standalone Korean Ulsan report from the retained Word reference."""
from pathlib import Path
from collections import Counter
import csv,json,hashlib,copy,zipfile
from docx import Document
from docx.shared import Inches,Pt,RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT,WD_CELL_VERTICAL_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from PIL import Image

ROOT=Path(__file__).resolve().parents[2];OUT=ROOT/'data/workspace/documents/20261008_ulsan_run_report'
REF=OUT/'qa/template/reference.docx';DEST=OUT/'ulsan_operation_evaluation_report_20261008.docx'
def load(n):return json.loads((OUT/n).read_text(encoding='utf-8'))
def read(n):
    with (OUT/'tables'/n).open(encoding='utf-8-sig',newline='') as f:return list(csv.DictReader(f))
def n(r,k):return float(r[k]) if r.get(k) not in ('',None) else 0.
def fmt(v,d=1):return f'{v:,.{d}f}'
def clock(t):
    t=round(float(t));return f'{t//3600:02}:{t//60%60:02}:{t%60:02}'
S=load('summary.json');F=read('flights.csv');P=read('facilities.csv');U=read('unfinished_flights.csv');A=read('aircraft.csv');ENV=load('environment.json');CAP=load('figure_captions.json')
assert len(F)==1141 and S['gate_completed']==1030 and not S['geometry_changed_ports']
inventory=load('qa/template/reference_inventory.json');assert hashlib.sha256(REF.read_bytes()).hexdigest()==inventory['sha256']
doc=Document(REF);body=doc._element.body
for element in list(body):
    if element.tag!=qn('w:sectPr'):body.remove(element)
sec=doc.sections[0];sec.header.paragraphs[0].text='AeroDT  울산 UAM 운항 시뮬레이션 결과 및 적합성 평가'
foot=sec.footer.paragraphs[0]
for r in foot.runs:
    if '2026년' in r.text:r.text='2026년 10월 8일  |  '
doc.core_properties.title='울산 UAM 운항 시뮬레이션 결과 및 적합성 평가';doc.core_properties.subject='80대 1141편 단일 운항 기록의 처리 실적과 장시간 정체 분석';doc.core_properties.author='AeroDT 운항 분석';doc.core_properties.keywords='울산 UAM 운항 기록 버티포트 GATE 대기 근접 평가'
figures=0;tables=0;pages=[]
def p(text='',bold=False,size=None):
    para=doc.add_paragraph();r=para.add_run(text);r.bold=bold
    if size:r.font.size=Pt(size)
    return para
def h(text):return doc.add_paragraph(text,'Heading 2')
def page(title):
    pages.append(title);para=doc.add_paragraph(title,'Heading 1');para.paragraph_format.page_break_before=True
def table(headers,rows,widths=None,small=9.5):
    global tables
    tables+=1; t=doc.add_table(rows=1,cols=len(headers));t.alignment=WD_TABLE_ALIGNMENT.CENTER;t.autofit=False
    widths=widths or [7/len(headers)]*len(headers)
    for c,w in zip(t.columns,widths):c.width=Inches(w)
    for c,x in zip(t.rows[0].cells,headers):c.text=str(x)
    for row in rows:
        for c,x in zip(t.add_row().cells,row):c.text=str(x)
    borders=OxmlElement('w:tblBorders')
    for side in ('top','left','bottom','right','insideH','insideV'):
        e=OxmlElement('w:'+side);e.set(qn('w:val'),'single');e.set(qn('w:sz'),'4');e.set(qn('w:color'),'D9D9D9');borders.append(e)
    t._tbl.tblPr.append(borders)
    for ri,row in enumerate(t.rows):
        pr=row._tr.get_or_add_trPr();pr.append(OxmlElement('w:cantSplit'))
        if ri==0:pr.append(OxmlElement('w:tblHeader'))
        for ci,c in enumerate(row.cells):
            c.width=Inches(widths[ci]);c.vertical_alignment=WD_CELL_VERTICAL_ALIGNMENT.CENTER
            pr=c._tc.get_or_add_tcPr();marg=OxmlElement('w:tcMar')
            for side in ('top','left','bottom','right'):
                e=OxmlElement('w:'+side);e.set(qn('w:w'),'85' if side in ('top','bottom') else '95');e.set(qn('w:type'),'dxa');marg.append(e)
            pr.append(marg)
            if ri==0:
                sh=OxmlElement('w:shd');sh.set(qn('w:fill'),'E7EEF3');pr.append(sh)
            for para in c.paragraphs:
                para.paragraph_format.space_after=Pt(0);para.paragraph_format.space_before=Pt(0);para.paragraph_format.line_spacing=1.12
                para.alignment=WD_ALIGN_PARAGRAPH.LEFT if ci==0 or widths[ci]>1.8 else WD_ALIGN_PARAGRAPH.CENTER
                for run in para.runs:run.font.size=Pt(small);run.bold=ri==0
    gap=doc.add_paragraph();gap.paragraph_format.line_spacing=1;gap.paragraph_format.space_after=Pt(4);gap.add_run().font.size=Pt(3)
    return t
def fig(name,cap=None,maxheight=4.35,width=7):
    global figures
    path=OUT/'figures'/(name+'.png');im=Image.open(path);w,hg=im.size
    q=doc.add_paragraph();q.alignment=WD_ALIGN_PARAGRAPH.CENTER;q.paragraph_format.line_spacing=1;q.paragraph_format.space_after=Pt(3);q.paragraph_format.keep_with_next=True
    q.add_run().add_picture(str(path),width=Inches(min(width,maxheight*w/hg)))
    figures+=1;doc.add_paragraph(f'그림 {figures}  '+(cap or CAP[name]),'Caption')

pages.append('표지')
doc.add_paragraph('울산 UAM 운항 시뮬레이션\n결과 및 적합성 평가','Title')
doc.add_paragraph('10개 버티포트 80대 1141편 단일 운항 기록 분석','Subtitle')
p('운용일 2026년 10월 7일\n보고서 작성일 2026년 10월 8일',size=13)
p('대상 실행 9d3eee8b8683bfc1-358709',size=10)
p('울산 네트워크에서 실행된 운항의 실제 사건과 위치 기록을 분석하여, 계획 수요의 처리 실적과 운항 절차의 적용 결과를 평가한다. 특히 장시간 남은 GATE 대기와 공중 대기가 후속 운항에 미친 영향을 구체적인 시설·기체·시각으로 제시한다.')
p('관측 종료까지 GATE에 도착한 운항은 1,030편이다. 계획 종료 시점에는 952편이 완료됐고, 마지막 완료 이후 약 38시간 동안 추가 완료가 없었다. 운항 실행과 다기체 처리 실적은 확인되지만, 계획시간 내 완결성과 정체 해소는 개선이 필요하다.',bold=True)
table(['기준','관측 범위'],[['운항 계획','1,141편 80대 10시설'],['계획 시각','06:30:00부터 21:29:57까지'],['분석 종료','누적 64:51:39 일시정지'],['주요 근거','원시 사건 216,510건 궤적 2,968,426행'],['중점 평가','처리 실적 지연 대기 정체 근접 절차 에너지 제한']],[1.45,5.55])
p('자료의 누적 시각은 같은 운용일의 시계를 계속 센 값이다. 64:51:39는 시작 이후 경과시간 58시간 21분 39초에 해당한다. 이 보고서는 관측 종료 시점의 상태를 기준으로 한다.',size=10)

page('1 핵심 결과와 평가 결론')
table(['평가 항목','관측 결과','판단'],[['계획시간 내 GATE 완료','952 / 1,141편 83.4%','계획 종료 시 189편 미완료'],['관측 종료 GATE 완료','1,030 / 1,141편 90.3%','111편 미완료'],['접지','1,036편','6편은 접지 뒤 GATE 미도달'],['미출발','97편 23대에 걸침','계획 분모에 포함'],['공중 미완료','8편 모두 hold 단계','대기 해소 미확인'],['장시간 정체','마지막 완료 뒤 37.96시간','완료 실적 증가 없음'],['접지 정시성','5분 이내 155 / 1,036편 15.0%','접지한 편의 조건부 결과'],['최소 표본 거리','1.645070m climb / hold','분리 성능 추가 검증 필요'],['에너지 고갈 경고','703편 record_only 정책','실제 에너지 운항 가능성 입증 아님']],[1.65,2.55,2.8])
p('핵심 개선 대상은 울산역·중구 우정혁신도시·효문역/울산공항에 집중된 도착 처리 정체다. 세 시설은 GATE가 각각 8개 모두 점유됐고, 접지 후 대기 6편과 공중 대기 8편이 남았다. 시설별 여유와 후속 출발을 함께 고려하는 복구 절차가 필요하다.')
p('부하 규모는 편성 80대와 실제 동시 운항을 구분한다. 전체 궤적 표본에서 공중 단계(climb·cruise·descent·hold·landing)는 최대 30대였고, 지상 이동을 포함한 기록 기체는 최대 39대였다. 이는 이번 실행의 관측 부하이며 검증된 수용량 상한을 의미하지 않는다.')
p('조종기 실패 이벤트는 0건이다. 그러나 장시간 미완료, 매우 작은 표본 분리거리, 에너지 고갈 경고가 함께 존재하므로 이를 전체 운용의 적합성 통과로 판정하지 않는다.',bold=True)

page('2 분석 대상과 자료의 범위')
p('본 평가는 사용자가 수행한 단일 울산 운항을 대상으로 한다. 10개 시설·80대·1,141편의 계획에 대해 일시정지 상태를 읽고 원시 사건과 궤적을 보존했다. 같은 입력을 여러 번 실행한 반복시험이나 통계적 신뢰구간 평가가 아니다.')
table(['자료','내용','확인 범위'],[['scenario status','같은 실행 ID 일시정지 상태','수집 전후 시각·기록 카운터 동일'],['events.jsonl','216,510건 연속 사건','순번 1부터 216,510까지 연속'],['tracks.jsonl','2,968,426행 173,732시각','약 1.0~1.6초 간격 반올림 위치'],['proximity.json','173,734회 원래 상태 표본','동일 기체 쌍의 최소거리와 맥락'],['편별 분석 API','1,141개 계획과 관측 시각','사건 시각 3,423항목 교차 대조'],['시설과 조종사 상태','GATE 점유 14편의 현재 단계','원시 사건의 미완료 상태와 연결']],[1.5,2.6,2.9])
p('일시정지 상태의 궤적 기록 카운터는 2,968,485행이다. 파일에 반영된 원시 궤적은 마지막 59행이 적으며, 마지막 위치 시각은 64:51:33.7로 상태 조회보다 약 5.2초 앞선다. 버퍼에 남은 꼬리를 임의로 보충하지 않았다. 최종 14편의 위치·단계는 별도로 보존한 상태 조회를 사용했다.')
p('계획 입력의 기체·OD·정원·배정 승객·출발 시각 1,141편을 보존된 계획과 대조했다. 시설 그림은 좌표·방향·배치·GATE·FATO·높이·기체 크기 정의가 같은 기존 렌더를 사용했다. 원 실행과 별개인 과거 반복시험 수치를 이번 실적으로 합산하지 않는다.')

page('3 운용 환경과 시험 설정')
desc=load('inputs/description.json');placements=desc['initial_state']['placements'];classes=Counter(a['seats'] for a in placements)
table(['구분','설정 또는 관측'],[['운용 지역','울산 실증 3시설과 울산 7시설 총 10시설'],['시설 자원','시설별 FATO 4개 GATE 8개 총 FATO 40개 GATE 80개'],['FATO 역할','시설별 이륙 2개 착륙 2개. 신명로는 F1·F4 이륙 / F2·F3 착륙, 그 외는 F1·F3 이륙 / F2·F4 착륙'],['기체 편성','80대  '+', '.join(f'{k}인승 분류 {v}대' for k,v in sorted(classes.items()))],['계획 편수','4인승 510편 6인승 397편 8인승 234편'],['계획 배정 승객','6,288명 정원 합계 6,294석'],['운항 엔진','native FastPhysics 및 SimpleFlight 기반 운항'],['최종 활성 모델','쿼드 틸트1600 및 전방 틸트1600 식별자 관측'],['계획 항로','1,141편 모두 저장 경유점 사용 직접 항로 대체 0편']],[1.65,5.35])
p('좌석 분류와 실제 native 물리 모델은 별도 구분이다. 4·6·8인승이라는 계획 분류만으로 각 기종의 실제 성능·인증 수준이 검증됐다고 해석하지 않는다. 지상 이동은 운영 모델의 별도 지상 표현을 사용한다.')
p('원 실행 시점의 DLL·모델 파일 해시는 별도로 남아 있지 않아 완전히 같은 바이너리의 재현 여부는 확인할 수 없다. 현재 파일로 수행한 보조 검증은 원 실행 결과와 구분했다.',size=10)
p('보존 정책은 도착 GATE를 접지 후 배정하며, 출발 용량 보호와 주변 교통 분리 대기를 사용한다. 서로 다른 FATO와 혼합 이착륙을 분리된 것으로 가정하는 옵션이 켜져 있다. 이 정책 가정과 실제 근접 관측을 후반부에서 함께 검토한다.')

page('3 울산 항로망과 시설 위치');fig('network',maxheight=5.6)
p('항로는 저장된 설계 지점과 연결에서 추출했다. 북쪽 신명로, 남쪽 남창역, 서쪽 울산 UAM 클러스터·울산역, 동쪽 일산 선착장을 포함한 네트워크다. 시설 ID는 모든 실적표와 원시 로그를 연결하는 기준이다.')

page('3 실제 운항에서 관측된 궤적');fig('observed_routes',maxheight=5.6)
p('계획 항로와 비행 기록을 서로 구분해 보존했다. 그림은 실제 기록에서 추출한 경로의 분포를 보여주며, 선의 밀도는 공간 이용이 겹치는 구간을 나타낸다. 지도상의 겹침만으로 같은 시각의 근접을 판정하지 않고 시각을 맞춘 좌표로 별도 점검했다.')

for group in range(5):
    page('3 울산 버티포트 모델과 배치 '+str(group+1))
    for port in ENV['ports'][group*2:group*2+2]:
        fig(port['id'].lower(),maxheight=2.85)
        p(f"{port['id']}  위도 {port['latitude']:.6f}°N  경도 {port['longitude']:.6f}°E  플랫폼 높이 {port['platform_height_m']:g}m  방향 {port['heading_deg']:g}°",size=9)
    p('시설 중심 좌표와 저장 형상을 사용한 도면이며 지면 기준의 모델 표현이다. 확정 부지 주소·도시 장애물·지형 여유의 검증과는 별개다.',size=9)

page('4 계획 수요와 미완료 수요의 분포');fig('od',maxheight=4.5)
p('계획 OD가 여러 시설로 분산돼 있어도 도착 시점의 GATE 점유와 후속 출발이 맞지 않으면 일부 목적지에 대기가 누적될 수 있다. 오른쪽 미완료 분포는 이러한 네트워크 잔여 수요가 어디에 남았는지를 보여준다.')
table(['계획 지표','값'],[['계획 편수와 기체','1,141편 80대'],['좌석 합계와 배정 승객','6,294석 6,288명'],['출발한 편의 배정 승객','5,728명'],['접지한 편의 배정 승객','5,674명'],['GATE 완료 편의 배정 승객','5,648명']],[3,4])
p('승객 값은 해당 사건을 완료한 편에 계획상 배정된 승객을 합한 값이다. 별도로 실측한 승객 이동 실적이나 미충족 시장 수요가 아니다.',size=10)

page('5 운항 완료와 미완료의 구성');fig('outcomes',maxheight=3.8)
p('완료 기준은 접지와 GATE 도착을 구분한다. 조종사와 분석 화면의 접지 기준 완료는 1,036편, 운항 상태의 GATE 기준 완료는 1,030편이다. 이 차이 6편은 접지 후 GATE 배정 또는 연결 경로를 기다리는 상태다.')
table(['분류','편수','전체 계획 대비'],[['GATE 완료',1030,'90.3%'],['접지 후 대기',6,'0.5%'],['공중 미완료',8,'0.7%'],['미출발',97,'8.5%'],['합계',1141,'100.0%']],[3,2,2])
p('111편의 미완료를 실패 이벤트 0건이라는 값으로 지우지 않는다. 이들의 미래 완료시각은 관측되지 않았으므로 지연 통계에서 완료한 편과 같은 값으로 대체하지 않았다.')

page('5 누적 실적과 장시간 정체');fig('progress',maxheight=4.8)
table(['시점','출발','접지','GATE 완료'],[[r['label']+' '+clock(r['time_s']),r['departed'],r['touchdowns'],r['gate_completed']] for r in S['checkpoints']],[3.4,1.2,1.2,1.2])
p('계획 종료 이후 추가 GATE 완료는 78편이다. 그러나 마지막 완료 시각 26:54:07부터 관측 종료까지 37시간 57분 32초 동안 누적 완료는 그대로였다. 시간이 충분히 더 흐르면 자연히 해소된다는 가정은 이번 기록으로 지지되지 않는다.',size=10)

page('5 시간대별 계획과 실제 처리');fig('hourly',maxheight=3.9)
p('계획 종료 시각은 21:29:57이다. 예정된 운항을 종료 시각 안에 모두 배출하지 못했고, 이후에도 출발과 도착이 이어졌다. 이때 후반의 처리량을 정상적인 추가 수요의 수용 능력으로 해석하지 않는다. 남은 계획을 늦게 처리하는 구간이기 때문이다.')
table(['시간 기준','GATE 완료','미완료'],[['계획 종료 21:29:57',952,189],['24:00:00',1004,137],['30:00:00',1030,111],['64:51:39',1030,111]],[3.4,1.8,1.8])
p('후속 평가에서는 영업시간 안의 처리율, 영업시간 이후 잔여 운항의 해소 시간, 마지막 완료 이후 무진전 시간을 별도 지표로 유지한다. 하루 계획의 실행이 길어졌다는 사실과 여러 날의 반복운항 성공을 구분해야 한다.')

page('6 출발과 도착 지연의 분포');fig('delay',maxheight=3.65)
table(['지표','대상 편수','평균 분','중앙값 분','p95 분'],[[label,S[key]['n'],fmt(S[key]['mean']/60),fmt(S[key]['p50']/60),fmt(S[key]['p95']/60)] for label,key in [('출발 지연','departure_delay_s'),('접지 지연','arrival_delay_s'),('GATE 지연','gate_delay_s')]],[1.8,1.2,1.3,1.3,1.4])
p('출발 지연의 중앙값은 17.8분, 접지 지연의 중앙값은 22.0분이다. p95는 각각 340.6분과 340.9분으로 긴 꼬리가 나타난다. 접지 지연 5분 이내는 접지한 1,036편 중 155편이다.')
p('지연 통계는 해당 사건이 발생한 편을 분모로 사용한다. 최종 미출발 97편과 미접지 8편은 이 분포의 오른쪽 끝에 임의로 끼워 넣지 않았으며, 별도의 미완료 지표로 공개했다.',size=10)

page('6 시설별 완료와 지연 비교');fig('facility_results',maxheight=4.8)
p('울산역의 접지 지연 p95는 558.7분으로 10개 시설 중 가장 크다. 신명로·남창역·일산 선착장 역시 긴 지연 꼬리가 관측된다. 목적지별 실적은 그 시설 자체뿐 아니라 출발지와 기체의 앞선 임무 지연이 전파된 결과이므로 단일 시설 결함으로 단정하지 않는다.')
p('울산역·우정혁신도시·효문역/울산공항은 최종 미완료 기체가 집중된 시설이다. 이 세 곳을 중심으로 도착 GATE 점유, 접지 후 배정 대기, 후속 출발 가능성, 공중 재진입 경로를 같은 시간축에서 점검할 필요가 있다.')

page('6 시설별 정량 실적')
table(['시설','계획 도착','종료 내 완료','최종 완료','접지 p95 분'],[[r['id']+' '+r['name'].split(',')[0],r['planned_arrivals'],r['completed_by_close'],r['gate_completed'],fmt(n(r,'arrival_p95_s')/60)] for r in P],[2.65,1.05,1.1,1.05,1.15],9)
p('종료 내 완료는 계획 종료 시각 21:29:57 이전의 GATE 도착을 뜻한다. 최종 완료는 일시정지 시점 64:51:39까지의 GATE 도착이다. 표의 계획 도착 합은 1,141편이고 최종 완료 합은 1,030편이다.')
h('시설 성능을 해석하는 순서')
p('먼저 계획 수요와 처리 편수를 비교하고, 다음으로 미완료 상태와 지연 분포를 확인한다. 접지한 편만의 지연이 작더라도 미접지·미출발이 많이 남으면 전체 서비스 성능은 좋다고 할 수 없다. 처리율·정시성·잔여 기체 상태를 함께 유지한다.')
p('시설별 배치가 모두 FATO 4개·GATE 8개라고 해서 처리 능력이 동일한 것은 아니다. 연결 항로 길이, OD 흐름, 도착 시점의 점유와 기체 순환이 함께 작용한다. 시설 증설의 효과는 같은 수요·초기 배치를 고정한 대조 실행에서 확인해야 한다.')

page('7 체공 대기의 완료 편향');fig('holds',maxheight=3.85)
table(['대상','기록된 체공 대기'],[['GATE 완료 1,030편','평균 2.54분 p95 12.42분'],['공중 미완료 8편','개별 약 37.4~41.4시간'],['공중 미완료 8편 합계',fmt(S['ongoing_airborne_hold_total_s']/3600)+' 기체 시간']],[2.9,4.1])
p('완료편만 보면 체공 대기가 비교적 짧게 보이지만, 매우 오래 기다리는 편은 아직 완료하지 않아 그 집계에서 빠진다. 실제 조종사 누적 hold_s와 완료 상태를 같이 제시해야 이 선택 편향을 피할 수 있다.')
p('PSU의 허가 대기, 지상 경로 대기, 조종사의 체공 대기는 서로 다른 시간이다. 본 절은 hold_s를 사용하며, 명령 사이의 시간이나 출발 이후 전체 경과를 체공 대기시간으로 치환하지 않는다.')

page('7 미완료 운항의 시간 경과');fig('unfinished_timeline',maxheight=4.7)
p('8편은 아직 접지하지 않았고 6편은 접지한 뒤 GATE에 도착하지 않았다. 관측 종료 시점의 두 집단을 분리하면 복구가 필요한 단계가 명확해진다. 예를 들어 FPL000038은 06:35:12 출발 계획이었으나 실제 출발은 24:04:02였고, 관측 종료까지 접지하지 못했다.')
p('이 그림의 길이는 각 단계에서 관측된 경과의 하한이다. 아직 발생하지 않은 접지·GATE 완료 시각을 만들어 넣지 않았다. 복구 시험에서는 현재처럼 오랫동안 머무는 상태가 해제되는지와 실제 후속 사건이 발생하는지를 확인해야 한다.')

page('7 GATE 점유와 도착 처리의 정체');fig('gate_occupancy',maxheight=3.8)
table(['도착 시설','GATE 점유','접지 후 대기','공중 미완료'],[['울산역 VP022','8 / 8',2,3],['우정혁신도시 VP024','8 / 8',2,3],['효문역 울산공항 VP025','8 / 8',2,2]],[3.1,1.3,1.3,1.3])
p('같은 시점에 다른 7개 시설에는 합계 14개의 빈 GATE가 있다. 그러나 빈 GATE가 다른 목적지에 있다는 사실만으로 현재 도착편을 처리할 수 있는 것은 아니다. 목적지 변경·공차 재배치·후속 출발 조정 등 별도 운용 절차가 필요하다.')
p('관측은 GATE가 가득 찬 시설의 도착 대기와 장시간 무진전이 함께 존재함을 보여준다. 모든 차단 관계가 완전히 분석됐다는 뜻은 아니며, 단일 원인의 교착으로 확정하기 전에 기체·자원·순서의 의존 관계를 재구성해야 한다.',size=10)

page('7 접지 후 GATE 미완료 6편')
ground=[r for r in U if r['phase']=='gate_in']
table(['운항과 기체','목적지','접지 시각','접지 후 경과 시간'],[[r['flight_id']+'\n'+r['aircraft_id'],r['destination'],clock(r['actual_arrival_s']),fmt(n(r,'post_touchdown_s')/3600,2)] for r in ground],[2.15,1.1,1.55,2.2])
p('이 6편은 모두 접지 사건이 있지만 arrival_gate_assigned와 in_block 사건이 없다. 최종 관측의 GATE 배정은 모두 미확정이며, 사용 가능한 GATE 또는 연결 경로가 없다는 지상 대기 사유가 확인된다.')
p('각 편의 접지 후 경과는 약 40.0~41.2시간이다. 이미 착륙했다는 이유만으로 임무를 완료 처리하면 이 정체가 사라져 보인다. 본 보고서의 최종 완료는 GATE 사건을 요구한다.')
h('복구 절차의 확인 항목')
p('현재 점유 기체의 다음 출발 가능 여부, 출발 경로의 차단 기체, 도착 GATE 후보, FATO에서 GATE까지의 연결 경로를 동시에 확인한다. 비어 있는 자원을 강제로 만들어 내거나 현재 상태를 성공으로 바꾸는 방식은 복구의 검증이 아니다.')

page('7 공중 미완료 8편')
air=[r for r in U if r['phase']=='hold']
table(['운항과 기체','목적지','체공 대기 시간','고도 m'],[[r['flight_id']+'\n'+r['aircraft_id'],r['destination'],fmt(n(r,'hold_s')/3600,2),fmt(n(r,'altitude_m'))] for r in air],[2.3,1.3,1.9,1.5])
p('최종 조종사 지시에는 최종 패드 점유 확인, 복귀 경로 교통 통과 대기, 예측 슬롯 대기 등이 남아 있다. 일부 기체는 재진입 상태 returning으로 표시된다. 이 표는 단순히 상공에 기체가 있다는 사실과 어떤 단계의 지시를 기다리는지를 연결한다.')
p('누적 대기시간만큼 실제 배터리로 체공할 수 있다고 가정할 수 없다. 대표 에너지 모형은 기록 전용이며, 최종 14개 활성 운항의 SOC는 모두 0%로 표시된다. 에너지 제한을 함께 적용한 복구 가능성을 별도로 시험해야 한다.')

page('7 미완료 기체의 공간적 분포');fig('final_positions',maxheight=5.4)
p('원시 상태의 좌표와 기체 식별자를 유지해 도착 시설 주변의 잔여 운항을 표시했다. 점의 수와 위치는 표의 14편과 대응한다. 정지된 화면에서 표식이 겹치는 모습만으로 물리적 충돌 여부를 판정하지 않는다.')

page('7 미출발 97편과 기체 순환')
pending=sorted([r for r in A if n(r,'unstarted')>0],key=lambda r:-n(r,'unstarted'))
table(['기체','계획 편수','GATE 완료','미출발'],[[r['aircraft'],r['planned'],r['gate_completed'],r['unstarted']] for r in pending[:12]],[1.8,1.7,1.75,1.75])
p('미출발 97편은 23대에 걸쳐 있다. 현재 미완료 14편을 수행하는 기체의 후속 계획은 50편이며, 나머지 47편은 다른 9대에 속한다. 표는 미출발 편수가 큰 12대를 보여주고 전체 80대의 실적은 별도 CSV에 수록했다.')
p('따라서 현재 14편의 대기 해소만 확인하는 것으로 모든 잔여 수요의 정상 처리를 보장할 수 없다. 기체별 다음 임무의 출발지 일치, 가용 GATE, 도착 수용 가능성, 이전 임무 종료 조건을 함께 추적해야 한다.')

page('8 최소 거리 사례의 원시 근거');fig('minimum_pair',maxheight=3.7)
m=S['source_minimum_pair']['minimum_3d']
table(['항목','관측'],[['시각',clock(m['time_s'])+' 원자료 '+fmt(m['time_s'],3)+'초'],['기체와 운항','UAM0075 FPL000482  /  UAM0078 FPL000483'],['비행 단계','climb 상승  /  hold 대기'],['수평 수직 거리',fmt(m['horizontal_m'],6)+'m  /  '+fmt(m['vertical_m'],6)+'m'],['3차원 표본 거리',fmt(m['distance_3d_m'],6)+'m'],['독립 궤적 대조','반올림 위치 계산 1.651421m 같은 시각과 기체 쌍']],[1.65,5.35],9)
p('원래 근접 기록은 적어도 한 기체가 airborne인 쌍을 대상으로 한다. 최소 사례의 두 단계는 상승과 대기로 확인됐다. 값은 기체 중심 위치의 표본 거리이며 형상 충돌·다운워시·연속시간 최소거리를 계산한 결과가 아니다.',size=10)

page('8 근접 점검의 분포와 해석');fig('proximity_screen',maxheight=3.75)
table(['보조 점검','결과'],[['조건','수평 120m 미만 및 수직 45m 미만 동시에 만족'],['대상 단계','climb cruise descent hold landing'],['기체 쌍 표본',fmt(S['trajectory']['pair_screen_samples'],0)],['해당 기체 쌍',S['trajectory']['screen_pairs']],['관측 간격','최대 1.6초 위치 소수점 반올림 자료']],[2.1,4.9])
p('이 점검의 수치는 초나 독립 사건 수가 아니다. 같은 쌍이 여러 표본에서 관측되면 각각 센다. 원래 airborne 플래그가 tracks에 없으므로 명시된 비행 단계로 범위를 정한 보조 점검이며, 어제의 1초 airborne 점검과 건수를 직접 비교하지 않는다.')
p('최소 사례와 많이 나타나는 단계 조합은 재현 우선순위를 정하는 근거다. 승인된 분리 기준의 적합성 또는 사고 확률로 전환하지 않는다.',size=10)

page('9 운용 주체별 절차 관측')
table(['주체와 기능','관측 근거','평가의 범위'],[['운항자 계획과 운항 집계','1,141편과 실제 사건 연결','계획 완료율과 지연 추적 가능'],['조종사 역할','1,044회 접근 요청 조종기 실패 0','임무 수행 관측이며 사람의 숙련도 평가 아님'],['PSU 도착 권한','최종 권한 1,036 접지 1,036','접지 전 권한 사건 존재 확인'],['PSU 도착 GATE 배정','1,030회 GATE 배정과 in_block','접지 이후 순서 유지 6편은 미배정'],['시설 운영과 지상 관제','3시설 GATE 포화 6편 지상 대기','폐색 해소와 후속 순환 미확인'],['운항지원 정보','위치와 정책 기반 분리 판단','실제 기상 감시 오차 통신 장애는 미평가']],[1.6,2.65,2.75])
p('사건 순서 검사에서는 권한 없이 발생한 접지와 접지보다 앞선 도착 GATE 배정이 발견되지 않았다. 그러나 서로 다른 FATO의 권한이 유효해도 실제 위치는 가까워질 수 있다. 절차의 사건 순서와 공간 분리는 별도 검사로 유지한다.')
p('PSU 판단은 21,318건, 교통 자문은 10,943건 기록됐다. 이 수치는 시스템의 판단·자문 기록량이며 관제사 업무량이나 고유 충돌 수가 아니다. 사람이 참여하는 적합성 평가는 응답시간·누락·부하를 별도로 측정해야 한다.')

page('9 사건 시각과 결과의 교차 검증')
table(['검증','결과'],[['1,141편 계획 대응','기체 OD 정원 배정 승객 출발 시각 일치'],['실제 시각 교차 대조','off_block touchdown in_block 3,423항목 일치 미발생값 포함'],['원시 사건 순번','216,510건 연속 중복과 순번 공백 없음'],['접지 권한 선행','접지 1,036편에서 선행 사건 확인'],['접지 후 GATE 순서','배정 1,030편에서 순서 확인'],['파일 무결성','원본 복사본 크기와 SHA256 일치'],['근접 독립 계산','1.645070m와 반올림 재계산 1.651421m 대응']],[2.25,4.75])
p('원시 궤적 파일에 airborne 플래그와 정밀 actuator 상태가 모두 들어 있는 것은 아니다. 따라서 로그가 없는 내용을 역으로 만들어 내지 않고, 원래 근접 기록과 최종 조종사 관측을 보완 자료로 연결했다.')
p('현재 native 도착 권한 검증 2건도 별도로 통과했다. 이는 분석 환경 주변의 실행 확인이며, 원래 1,141편 운항을 다시 수행했다는 의미가 아니다. 원 실행의 실패 이벤트 0건과 이번 보조 검증의 통과를 혼합하지 않는다.')

page('10 에너지 기록이 제한하는 해석');fig('energy',maxheight=3.8)
p('에너지 모형은 representative_estimate이며 정책은 record_only다. 경고가 발생해도 물리 비행을 자동으로 중단시키지 않으므로, 에너지 부족량이 누적될 수 있다. 이번 기록에는 고갈 경고가 발생한 편이 703편이고, 최종 활성 14편 모두 SOC 0%로 표시된다.')
table(['관측','해석'],[['계속 진행된 장시간 체공','교통 상태 모델의 지속 관측'],['대표 모형의 고갈과 부족량','운용 제약을 추가할 필요가 있는 근거'],['현재 로그의 완료 편수','실제 배터리와 비상 여유를 만족한 편수 아님'],['다음 평가','최소 예비에너지 대체 착륙 충전 연결과 회전시간 동시 적용']],[2.3,4.7])
p('대기와 에너지 부족의 상관을 시설 운용의 직접 인과로 확정하지 않는다. 다만 현재의 수요와 대기 절차를 실제 운용 가능성으로 확장하려면 에너지 제한이 반드시 평가 안으로 들어와야 한다.',size=10)

page('11 실제 Cesium 관측 화면')
fig('cesium_final','같은 일시정지 시각 64:51:39의 저장 상태를 별도 Cesium 화면에서 확인했다. 최종 활동 기체 14대와 해당 편의 관측 궤적을 표시한다. 원래 운영 서버의 시계·운항 제어는 변경하지 않았다.',maxheight=5.25)
p('재생 화면에서는 울산 10개 시설의 위치와 미완료 기체의 단계가 원시 표와 대응하는지 확인했다. 화면에서 측정한 픽셀 거리를 분석 수치로 사용하지 않았고, 거리·지연·완료 수는 저장 사건과 좌표에서 계산했다.')
p('대표 혼잡 시점과 최소 거리 부근도 같은 원시 자료로 확인했다. 정지 화면은 공간적 맥락을 보여주며 기체 형상 충돌·도시 장애물 검증을 대신하지 않는다.')

page('12 개선 방향과 실행 우선순위')
table(['순서','구체적 개선 과제','확인할 결과'],[['1','최소 거리 1.645m 사례와 상승 대기 경로 재현','같은 입력의 고해상도 상대 궤적과 지시 추적'],['2','3개 포화 시설의 GATE FATO 출발 경로 의존 관계 분석','6편 지상 대기의 차단 원인과 해소 사건'],['3','8편 공중 대기 재진입과 패드 점유 조건 검토','안전한 재진입 접지 GATE 완료의 연속 기록'],['4','기체 후속 임무와 목적지 수용성 연동','미출발 97편까지 전체 배출 확인'],['5','에너지 제한과 대체 운용 적용','고갈 전에 실행 가능한 대체 착륙 충전 회전'],['6','수요 상한과 운용 종료 절차 조정','종료 전 완료율과 종료 후 잔여 해소시간 개선']],[.55,3.3,3.15])
p('우선순위는 자원을 늘리는 것보다 현재 정체가 어떤 조건에서 유지되는지 확인하는 데 둔다. 동일 초기 배치와 계획을 보존한 상태에서 한 번에 한 정책만 바꾸어, 완료율·대기·근접·에너지의 변화가 함께 개선되는지 비교한다.')
p('운용 수준의 대안에는 도착 수용량을 고려한 출발 보류, GATE 순환을 위한 출발 순서 조정, 공차 재배치와 대체 목적지가 포함된다. 이 보고서는 대안을 제시하며, 그 효과가 이번 실행에서 이미 검증됐다고 주장하지 않는다.')

page('12 후속 재시험의 판정 기준')
table(['시험','고정할 조건','비교하고 남길 결과'],[['정체 재현','이번 계획 초기 배치 정책 모델 버전','26:54 이후 사건 중단과 미완료 상태 재현'],['GATE 배출','같은 수요와 시설에서 정책 1개 변경','6편 배출 다음 출발 이후 도착 수용'],['공중 대기 해소','8편 재진입 조건과 현재 위치','분리거리 유지 접지와 GATE 완료'],['전일 계획 완료','1,141편과 종료 시각 유지','계획 종료 완료율 미완료 및 최종 배출시간'],['에너지 제약','대표 모형을 검증된 성능으로 대체','최소 SOC 예비에너지 고갈 전 대체 운용'],['변동성과 업무 절차','복수 시드 교통 변동 참여자 역할','분포와 재현성 응답시간 절차 누락 부하']],[1.35,2.7,2.95])
p('판정에서 분모 1,141편을 유지한다. 미출발편을 제거하거나 GATE 대기를 접지 완료로 바꾸어 완료율을 높이지 않는다. 종료 이후 관측 시간을 늘리더라도 같은 종료 시각의 실적을 함께 보존한다.')
p('이번에는 단일 실행을 분석했으므로 개선 효과의 신뢰구간을 제시하지 않는다. 대조시험은 같은 시드와 입력을 연결해 비교하고, 여러 반복에서 대기와 분리 성능이 동시에 유지되는지 확인한다.')

page('13 적용 판단과 남은 한계')
table(['판단 대상','결론','근거'],[['실제 시뮬레이션 운항 수행','수행 확인','1,044편 출발 1,030편 GATE 완료'],['계획시간 내 완결','미충족','21:29:57 시점 952편 완료'],['장시간 정체 해소','미확인','마지막 완료 뒤 약 38시간 무진전'],['공간 분리 성능','보완 필요','1.645m 최소 표본 거리'],['에너지 기반 운용 가능성','입증되지 않음','기록 전용 정책 고갈 경고 703편'],['사건 순서의 일관성','검사 범위 내 확인','권한 선행 접지 후 GATE 배정'],['실제 운용 주체 적합성','추가 평가 필요','사람 기상 감시 통신 요소 미평가']],[2.0,1.45,3.55])
p('이번 울산 운항은 네트워크 수준의 실행과 다수 운항 처리를 보여주지만, 시간 내 수요 처리·대기 해소·분리·에너지 조건을 함께 만족했다는 결론에는 도달하지 못했다. 보고서의 실적과 한계는 모두 같은 실행 식별자에 연결된다.',bold=True)
p('다음 단계는 완료 편수만 늘리는 것보다 장시간 잔여 상태를 재현하고 해소하는 것이다. GATE·출발·공중 대기를 함께 다루고, 작은 분리거리와 에너지 고갈이 개선된 상태에서 전체 계획의 배출을 확인해야 한다.')

page('부록 1 울산 시설 좌표와 설정')
table(['시설 ID와 명칭','위도 °N','경도 °E','높이 m','방향 °'],[[p0['id']+' '+p0['name'],f"{p0['latitude']:.6f}",f"{p0['longitude']:.6f}",p0['platform_height_m'],p0['heading_deg']] for p0 in ENV['ports']],[2.8,1.3,1.3,.8,.8],9)
p('모든 시설은 GATE 8개와 FATO 4개를 설정했다. 신명로는 F1·F4가 이륙, F2·F3이 착륙이며, 나머지 9개 시설은 F1·F3이 이륙, F2·F4가 착륙 역할이다. 위도·경도는 WGS84 십진도이며 높이는 저장된 플랫폼 모델 설정이다. 지형 고도나 법적 장애물 여유와 같은 값으로 해석하지 않는다.')
p('시설명은 설계상의 명칭이다. 이 표는 확정 도로명·지번 주소나 실제 부지 사용 승인을 표시하지 않는다. 필요한 경우 시설 중심 좌표와 부지 경계를 공인 주소·지적 자료에 대조해야 한다.')

page('부록 2 지표의 정의와 분모')
table(['지표','정의와 분모'],[['출발','off_block 사건 발생 편수 1,044'],['접지','touchdown 사건 발생 편수 1,036'],['GATE 완료','in_block 사건 발생 편수 1,030'],['계획시간 내 완료','in_block ≤ 77,397초인 편수 952'],['완료율','완료 편수 ÷ 전체 계획 1,141편'],['지연','max 0 실제 사건 시각−계획 시각'],['정시 접지','접지 지연 300초 이하 ÷ 접지 1,036편'],['미완료 관측 경과','현재까지 경과만 제시 미래 완료시간 미추정'],['체공 대기','조종사 누적 hold_s PSU 허가 대기와 별도'],['최소 표본 거리','같은 시각의 구면 수평거리와 고도차의 hypot'],['보조 근접 표본','명시한 공중 단계 쌍의 수평120 수직45 동시 미달'],['24시 이후 표기','같은 운용일의 누적 시각 유지']],[1.8,5.2])
p('1,141편은 한 시나리오에 포함된 반복 운항이며 독립된 1,141회의 실험 반복이 아니다. 이번 자료의 백분위는 편별 관측 분포이며 평균의 통계적 신뢰구간을 뜻하지 않는다.',size=10)

page('부록 3 원시 근거와 재현 방법')
table(['근거','역할'],[['실행 ID','9d3eee8b8683bfc1-358709'],['원시 사건과 궤적','simulation/scenarios/2026-10-07/9d3eee8b8683bfc1-358709'],['원래 근접 기록','logs/runs/20261007T115653Z-466d8210'],['수집 기록','logs/runs/20261008T040747Z-18265afc'],['별도 native 확인','logs/runs/20261008T041712Z-d416841c'],['보고서 재현 코드','project_support/ulsan_run_report'],['전체 편별 표','tables/flights.csv 1,141편'],['좌표와 시설 실적','tables/facilities.csv 및 inputs/vertiports.json'],['원시 무결성','inputs/manifest.json 크기와 SHA256'],['최소 사례','source_pair_minima.csv 및 minimum_pair_trace.csv']],[1.7,5.3],9)
p('분석은 동결된 입력 복사본을 읽으며 운용 서버에 재생·중지·초기화 명령을 보내지 않았다. 원래 파일의 사건·위치·실패를 변경하지 않았다. 사건 시각과 완료 수, 반올림 궤적의 거리, 원래 정밀 근접 기록을 서로 대조했다.')
p('재현 순서는 collect_run.py, analyze_run.py, plot_run.py, verify_run.py, build_report.py이다. 이미 수집된 결과를 보존하려면 수집을 다시 실행하지 않고 동결 입력으로 분석한다. 문서는 별도로 렌더링하여 모든 페이지를 검사한다.',size=10)

doc.save(DEST)
structure={'document':str(DEST),'expected_pages':len(pages),'page_headings':pages,'figures':figures,'tables':tables,'source_reference_sha256':inventory['sha256']}
(OUT/'report_structure.json').write_text(json.dumps(structure,ensure_ascii=False,indent=2),encoding='utf-8')
with zipfile.ZipFile(REF) as a,zipfile.ZipFile(DEST) as b:
    preserve=[r for r in inventory['parts'] if r['role']=='preserve']
    changes=[r['path'] for r in preserve if r['path'] not in b.namelist() or a.read(r['path'])!=b.read(r['path'])]
    assert not changes,changes
(OUT/'qa/template_fidelity.json').write_text(json.dumps({'status':'passed','preserve_only_parts':len(preserve),'changed_preserve_parts':changes,'reference_sha256':inventory['sha256'],'intentional_edits':['all body content replaced for the standalone Ulsan run','header subject and footer date','core metadata and new image relationships'],'section_geometry_preserved':doc.sections[0]._sectPr.xml==Document(REF).sections[0]._sectPr.xml},ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(structure,ensure_ascii=False))
