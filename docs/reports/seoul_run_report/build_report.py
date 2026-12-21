"""Create the standalone Korean Seoul report from the retained Word reference."""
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

ROOT=Path(__file__).resolve().parents[2];OUT=ROOT/'data/workspace/documents/20261009_seoul_run_report'
REF=OUT/'qa/template/reference.docx';DEST=OUT/'seoul_operation_evaluation_report_20261009.docx'
def load(n):return json.loads((OUT/n).read_text(encoding='utf-8'))
def read(n):
    with (OUT/'tables'/n).open(encoding='utf-8-sig',newline='') as f:return list(csv.DictReader(f))
def n(r,k):return float(r[k]) if r.get(k) not in ('',None) else 0.
def fmt(v,d=1):return f'{v:,.{d}f}'
def clock(t):
    t=int(float(t)+.5);return f'{t//3600:02}:{t//60%60:02}:{t%60:02}'
S=load('summary.json');F=read('flights.csv');P=read('facilities.csv');U=read('unfinished_flights.csv');A=read('aircraft.csv');ENV=load('environment.json');CAP=load('figure_captions.json')
assert len(F)==1964 and S['gate_completed']==1768 and not ENV['geometry_changed_vs_current']
inventory=load('qa/template/reference_inventory.json');assert hashlib.sha256(REF.read_bytes()).hexdigest()==inventory['sha256']
doc=Document(REF);body=doc._element.body
for element in list(body):
    if element.tag!=qn('w:sectPr'):body.remove(element)
sec=doc.sections[0];sec.header.paragraphs[0].text='AeroDT  서울 수도권 UAM 운항 시뮬레이션 결과 및 적합성 평가'
foot=sec.footer.paragraphs[0]
for r in foot.runs:
    if '2026년' in r.text:r.text='2026년 10월 9일  |  '
doc.core_properties.title='서울 수도권 UAM 운항 시뮬레이션 결과 및 적합성 평가';doc.core_properties.subject='107대 1964편 단일 운항 기록의 처리 실적과 장시간 정체 분석';doc.core_properties.author='AeroDT 운항 분석';doc.core_properties.keywords='서울 수도권 UAM 운항 기록 버티포트 GATE 대기 근접 평가'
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
doc.add_paragraph('서울 수도권 UAM 운항\n시뮬레이션 결과 및 적합성 평가','Title')
doc.add_paragraph('18개 버티포트 107대 1964편 전일 계획 실행 기록 분석','Subtitle')
p('보고서 작성일 2026년 10월 9일\n실행 기록 저장 시각 2026년 9월 29일 17시 19분 KST',size=12)
p('대상 실행 f7b650d57a75de67-525e41',size=10)
p('서울과 인천을 연결한 수도권 UAM 네트워크에서 계획 수요를 어느 정도 처리했는지, 운용 주체의 절차가 어디까지 이어졌는지 평가한다. 실제 사건과 위치 기록을 바탕으로 처리 실적, 지연, 장시간 잔여 운항, 근접 및 에너지 조건을 분석한다.')
p('계획 1,964편 중 관측 종료까지 1,768편이 GATE에 도착했다. 완료율은 90.02%이며 미완료 196편이 남았다. 마지막 완료 이후 22시간 이상 추가 완료가 없고 매우 작은 표본 분리거리와 에너지 고갈이 함께 관측되어, 전일 계획의 완결성과 실제 운용 적합성은 추가 개선이 필요하다.',bold=True)
table(['구분','분석 범위'],[['편성 규모','18개 시설 107대 1,964편'],['계획 시각','06:30:00부터 22:06:14까지'],['관측 종료 시각','누적 44:16:42.5  시작 이후 37시간 46분 42.5초'],['주요 근거','사건 927,419건  위치 2,643,835행'],['평가 목적','중고밀도 교통흐름 시나리오의 실행 실적과 절차 적합성']],[1.45,5.55])
p('전일 계획을 대상으로 장시간 실행한 단일 기록이다. 저장 시각은 파일이 기록된 시점이며, 운항 시나리오의 가상 날짜와 구분한다. 24시 이후 시각은 같은 운용일의 시계를 누적해 표시했다.',size=10)

page('1 핵심 결과와 평가 결론')
table(['평가 항목','관측 결과','판단'],[['계획시간 내 GATE 완료','1,767 / 1,964편 89.97%','종료 시 197편 미완료'],['최종 GATE 완료','1,768 / 1,964편 90.02%','관측 종료에도 196편 잔여'],['접지 후 GATE 미완료','5편 4개 시설','도착 처리 연결 개선 필요'],['공중 미완료','13편 5개 목적지','모두 hold 단계'],['미출발 계획','178편 49대에 분포','후속 수요까지 전체 분모 유지'],['완료 실적의 정체','22시간 08분 27.8초','관측 연장만으로 해소되지 않음'],['접지 정시성','5분 이내 798 / 1,772편 45.03%','계획 도착 시각 있는 접지편 기준'],['최소 정밀 표본 거리','1.655981m 순항 대기 조합','분리 절차 재검토 필요'],['에너지 고갈 경고','718편 record_only 정책','실제 배터리 운용 가능성 입증 아님']],[1.7,2.65,2.65])
p('시설별 정체 양상은 두 가지다. 여의도·목동·봉천·강남은 GATE가 모두 점유된 상태에서 접지 후 5편과 공중 11편이 남았다. 가산은 GATE 점유가 0/6인데도 공중 2편이 남아, GATE 포화만으로 모든 대기를 설명할 수 없다.')
p('107대 편성 중 궤적의 공중 단계 동시 관측은 최대 44대, 지상 이동을 포함한 활동 기록은 최대 61대였다. 이 값은 이번 시나리오의 실제 관측 부하이며 검증된 최대 수용량을 의미하지 않는다.')
p('조종기 실패 이벤트는 0건이다. 이 수치와 시간 내 완결·안전 분리·에너지 조건의 충족 여부를 구분해 평가해야 한다.',bold=True)

page('2 분석 자료와 시간 기준')
p('동일 실행 식별자의 사건, 궤적, 편별 CSV, PSU 대기 기록 및 정밀 근접 측정을 연결했다. 계획 편수와 기체 수는 원 요약을, 출발·접지·GATE 완료는 개별 사건을, 마지막 기체 상태는 궤적의 최종 시각을 기준으로 계산했다.')
table(['근거 자료','분량','대조 결과'],[['원시 사건','927,419건','순번 연속 OD와 기체 일치'],['위치 기록','2,643,835행 104,247시각','요약 행수 일치 시각 역전 없음'],['편별 CSV','1,964편','7,487항목 사건 기록과 일치'],['지상 진단','9,081건','진단 순번 연속'],['정밀 근접','104,247회 상태 표본','같은 실행 ID 마지막 시각 일치'],['시설 도면','18개 시설','2026년 10월 7일 설계 스냅샷']],[1.5,2.55,2.95])
p('계획 구간은 06:30:00~22:06:14이며 15시간 36분 14초다. 관측은 누적 44:16:42.5까지 이어져 계획 종료 이후 22시간 10분 28.5초를 더 포함한다. 시작 이후의 경과시간은 37시간 46분 42.5초이며, 누적 시각 44시간과 같은 값이 아니다.')
p('가상 날짜 필드는 비어 있다. 2026년 9월 29일 17:19:33.505 KST는 저장 타임스탬프이므로 가상 운용일로 대체하지 않는다. 보고서는 시각과 실행 ID로 모든 결과를 연결한다.')
p('계획 도착 시각이 없는 편은 FPL001953과 FPL001954다. 이 중 FPL001954는 접지했지만 지연을 계산할 수 없어 접지 지연 분모는 1,772편이다. 완료율 분모에는 두 편을 포함한 전체 1,964편을 유지했다.',size=10)

page('3 운용 환경과 적용 정책')
table(['설정 또는 관측','내용'],[['운용 지역','서울 17개 시설과 인천 1개 시설 총 18개'],['시설 자원','총 GATE 132개 FATO 56개 시설별 규모 상이'],['기체 편성','4인승 44대 6인승 36대 8인승 27대 총 107대'],['편수와 수요','4인승 971편 6인승 590편 8인승 403편'],['계획 승객과 정원','배정 승객 10,460명 정원 합계 10,648석'],['운항 엔진','native FastPhysics 및 SimpleFlight'],['도착 처리','접지 후 GATE 배정 출발 용량 보호 사용'],['근접 관련 정책','수평 120m 수직 45m 주변 교통 회피 사용'],['기록된 정책 가정','서로 다른 FATO 및 혼합 이착륙 분리 가정 사용'],['에너지 정책','대표 추정 모델 record_only 기록 전용']],[1.65,5.35])
p('FATO는 최종접근·이륙구역, GATE는 탑승·충전과 기체 회전을 위한 주기 위치다. 도착편이 접지했더라도 GATE에 도달하지 않으면 다음 운항 준비와 자원 회수가 끝나지 않은 것으로 구분했다.')
p('정책은 같은 실행의 근접 기록에 보존된 값을 사용했다. 시설 형상과 항로 도면은 10월 7일 설계 스냅샷이며, 현재 저장된 18개 시설의 좌표·방향·규모·역할·높이와 일치한다. 원 실행의 전체 환경 스냅샷은 별도로 저장되지 않아, 도면을 과거 실행 시점의 완전한 구성 증명으로 확대하지 않는다.')
p('좌석 분류는 편성 정보다. 좌석 수만으로 실제 기종의 성능이나 인증을 추론하지 않는다. 기상·감시·통신 장애·사람의 업무 부하는 이번 단일 실행의 별도 실험 변수로 평가되지 않았다.',size=10)

page('3 설계 항로망과 시설 위치')
fig('network',maxheight=6.1)
p('경유점과 FATO 종점의 위경도에서 별도 도면을 작성했다. 인천 연결과 서울 내부 상세를 분리해 넓은 지역 범위와 도심 연결을 함께 읽을 수 있게 했다. 시설 번호는 모든 실적 표와 좌표 부록에 동일하게 사용한다.',size=10)

page('3 실제 운항에서 관측한 경로')
fig('observed_routes',maxheight=6.1)
p('설계 도면과 독립적으로 실제 출발 1,786편의 위치를 추출했다. 이 그림은 경로가 분포한 공간을 보여준다. 두 기체가 같은 시각에 얼마나 가까웠는지는 뒤의 정밀 근접 기록과 시간 일치 표본 분석으로 확인했다.',size=10)

for group in range(9):
    page('3 버티포트 모델과 배치 '+str(group+1))
    for port in ENV['ports'][group*2:group*2+2]:
        fig(port['id'].lower(),maxheight=2.65)
        roles=[]
        for code,label in [('takeoff','이륙'),('landing','착륙'),('both','이착륙 공용')]:
            ids=' '.join(a['id'] for a in port['fatos'] if a['role']==code)
            if ids:roles.append(label+' '+ids)
        assert all(a['role'] in ('takeoff','landing','both') for a in port['fatos'])
        p(f"{port['id']}  {port['latitude']:.6f}°N  {port['longitude']:.6f}°E  GATE {port['gates']}개  높이 {port['platform_height_m']:g}m  방향 {port['heading_deg']:g}°",size=9)
        p('FATO 역할  '+'  '.join(roles),size=9)
    p('좌측은 저장 형상의 실제 3D 렌더, 우측은 같은 설계의 배치도다. 플랫폼 높이는 모델 설정이며 지형 고도나 장애물 여유를 뜻하지 않는다.',size=9)

page('4 계획 수요와 잔여 수요')
fig('od',maxheight=4.1)
table(['계획 지표','값'],[['계획 편수','1,964편 107대 18개 시설'],['정원 합계','10,648석'],['계획 배정 승객','10,460명'],['최종 미완료 계획','196편 전체 계획의 9.98%'],['계획 단계 미확정','도착 시각 미확정 2편']],[2.6,4.4])
p('개별 편의 승객 수가 저장 CSV에 없어 완료 편의 승객 합계는 산출하지 않았다. 요약의 passengers_carried 75를 누적 수송 실적으로 사용하지 않는다. 이번 보고서의 실적 분모는 사람 수 대신 원시 사건으로 검증되는 편수다.')

page('5 완료 실적과 잔여 운항')
fig('outcomes',maxheight=3.75)
table(['최종 상태','편수','전체 계획 대비'],[['GATE 완료','1,768','90.02%'],['접지 후 GATE 대기','5','0.25%'],['공중 미완료','13','0.66%'],['미출발','178','9.06%'],['합계','1,964','100.00%']],[3.2,1.9,1.9])
p('CSV의 flown은 접지를 뜻하므로 1,773편이다. 운항을 GATE 도착까지 마친 수는 1,768편이며, 두 기준의 차이 5편을 별도로 표시했다. 반올림된 각 비율의 합은 100%와 소폭 다를 수 있다.')
p('요약의 flights_remaining 178은 미출발 수다. 공중 13편과 접지 후 5편을 더하면 최종 미완료는 196편이다. 화면의 진행률 100%는 시간 진행을 나타낼 수 있으므로 전 계획 완료의 근거로 삼지 않는다.',size=10)

page('5 누적 실적과 장시간 정체')
fig('progress',maxheight=4.75)
table(['기준 시점','출발','접지','GATE 완료'],[[r['label']+' '+clock(r['time_s']),f"{r['departed']:,}",f"{r['touchdowns']:,}",f"{r['gate_completed']:,}"] for r in S['checkpoints']],[3.4,1.2,1.2,1.2])
p('마지막 GATE 완료는 22:08:14.7이며 관측 종료까지 22시간 08분 27.8초 동안 추가 완료가 없다. 계획 종료 뒤 추가 완료는 단 1편이다. 긴 관측 구간이 확보돼도 잔여 운항이 자연히 모두 해소되는 양상은 나타나지 않았다.',size=10)

page('5 시간대별 처리량과 동시 부하')
fig('hourly',maxheight=3.85)
table(['부하 지표','관측 결과'],[['최대 공중 단계 기체','44대 누적 06:48:07.5'],['최대 활동 기록 기체','61대 누적 06:49:20.9'],['최대 hold 단계 기체','13대 누적 22:29:23.2에 처음 도달'],['최종 상태','hold 13대 gate_in 5대 주기 89대'],['계획 종료 후 변화','추가 출발 3편 접지 0편 GATE 완료 1편']],[2.6,4.4])
p('공중 단계는 climb·cruise·descent·hold·landing으로 정의했다. 원시 tracks에는 airborne 플래그가 없어 takeoff를 제외한 명시적 단계 수를 사용했다. 따라서 공중 44대는 이 정의에 따른 부하 지표다.')
p('중고밀도라는 표현은 이번 계획 규모와 동시 부하를 설명하는 범위에서 사용한다. 부하를 단계별로 증가시킨 반복시험이 아니므로 107대나 시간당 편수를 수용량 한계로 제시하지 않는다.',size=10)

page('6 지연과 정시성')
fig('delay',maxheight=3.65)
table(['사건 기준','표본 편수','평균 분','중앙값 분','p95 분'],[[label,f"{S[key]['n']:,}",fmt(S[key]['mean']/60,2),fmt(S[key]['p50']/60,2),fmt(S[key]['p95']/60,2)] for label,key in [('출발','departure_delay_s'),('접지','arrival_delay_s'),('GATE 도착','gate_delay_s')]],[1.6,1.15,1.4,1.4,1.45])
p('접지 지연이 5분 이내인 편은 798편으로, 지연을 계산할 수 있는 1,772편의 45.03%다. 접지 지연 중앙값은 6.23분이지만 p95는 123.38분으로 일부 편에 긴 지연이 집중된다.')
p('지연은 사건이 관측된 편에 한정한 조건부 통계다. 최종 미완료 196편의 미래 완료시각을 추정해 평균에 넣지 않았다. 따라서 정시성 그래프는 전체 계획 완료율과 함께 해석해야 한다.')
p('GATE 지연은 원 in_block 사건의 late_s를 사용했다. 계획 GATE 시각을 별도 저장하지 않은 옛 기록이므로 계획 도착 시각에서 임의 지상 시간을 더해 복원하지 않았다.',size=10)

page('6 시설별 처리 실적과 지연')
fig('facility_results',maxheight=5.5)
p('가산의 GATE 완료는 계획 도착 103편 중 66편으로 64.08%다. 여의도는 접지 지연 p95가 315.54분으로 길다. 완료율과 지연은 서로 다른 문제를 드러내므로 둘 중 하나만으로 시설의 성능을 판정하지 않는다.')

page('6 시설별 결과 상세')
table(['시설','계획 도착','GATE 완료','완료율 %','미출발','공중 잔여','지상 잔여'],[[r['id'][2:]+' '+r['name'],r['planned_arrivals'],r['gate_completed'],fmt(n(r,'gate_completed')/n(r,'planned_arrivals')*100,1),r['not_departed'],r['airborne_unfinished'],r['ground_unfinished']] for r in P],[1.65,.85,.9,.9,.85,.95,.9],9)
p('계획 도착과 완료율은 목적지 기준이다. 미출발은 출발지 기준이며 같은 행의 잔여 공중·지상은 그 시설을 목적지로 하는 운항이다. 단위와 집계 방향이 다른 열을 서로 더하지 않는다.',size=10)
p('미아와 인천은 계획 도착이 모두 GATE 완료됐지만, 같은 네트워크의 다른 목적지 정체와 분리·에너지 문제가 남아 있다. 일부 시설의 100% 완료가 전체 운용 적합성을 대신하지 않는다.',size=10)

page('7 미완료 18편의 시간 경과')
fig('unfinished_timeline',maxheight=5.1)
p('이미 출발했으나 완료하지 못한 18편은 13편의 공중 대기와 5편의 접지 후 GATE 대기로 나뉜다. 가산행 FPL001368은 16:51:34.9에 출발해 관측 종료까지 접지하지 못했고, 누적 체공 대기는 27.27시간이다.')
p('완료한 1,768편의 체공 대기 평균은 56.73초, p95는 237.05초다. 출발한 모든 편으로 범위를 넓히면 평균은 667.53초가 된다. 끝까지 남은 편을 제외하면 대기 부담이 작아 보일 수 있어 두 분모를 구분했다.',size=10)

page('7 GATE 점유와 서로 다른 정체')
fig('gate_occupancy',maxheight=4.3)
table(['목적지','GATE 점유','접지 후 대기','공중 미완료'],[[r['name']+' '+r['id'],f"{r['standing']} / {r['gates']}",r['ground_unfinished'],r['airborne_unfinished']] for r in P if n(r,'ground_unfinished')+n(r,'airborne_unfinished')>0],[3.0,1.4,1.3,1.3])
p('132개 GATE 중 마지막 주기 기체가 점유한 곳은 89개다. 전체로는 43개 여유가 있지만 특정 목적지에 필요한 자원과 위치가 다르다. 또한 가산의 0/6 점유 사례는 GATE 개수만 늘리는 개선안으로 모든 정체를 해결할 수 없음을 시사한다.',size=10)

page('7 접지 후 GATE 미완료 5편')
ground=[r for r in U if r['phase']=='gate_in']
table(['운항과 기체','목적지','접지 시각','접지 후 경과 시간'],[[r['flight_id']+'\n'+r['aircraft_id'],r['destination'],clock(r['actual_arrival_s']),fmt(n(r,'post_touchdown_s')/3600,2)] for r in ground],[2.15,1.1,1.55,2.2])
p('5편 모두 마지막 PSU 결정에 사용 가능한 GATE 또는 연결 경로가 없다는 사유가 남아 있다. 도착지는 여의도 1편, 목동 1편, 봉천 1편, 강남 2편이며 각 시설의 GATE는 모두 점유된 것으로 재구성됐다.')
p('가장 오래 남은 FPL001723은 봉천에 20:22:05.2 접지한 뒤 약 23.91시간 동안 GATE에 도달하지 못했다. 원시 기록에는 접지 완료가 있으나 arrival_gate_assigned와 in_block은 없다. 접지 성공과 시설 회전 완료가 분리되는 구체적인 사례다.')
p('GATE 점유는 기체별 마지막 in_block과 이후 off_block의 순서로 재구성했다. 주기 89대라는 원 요약과 일치하고 동일 GATE 중복 점유는 없었다. 다만 저장된 최종 시설 상태 API가 없어 모든 지상 경로 예약과 자원 소유 관계가 복원된 것은 아니다.')
h('확인할 개선 효과')
p('복구 시험에서는 접지편의 이동 허가, GATE 도착, 충전·회전, 후속 출발까지 연속 사건이 발생하는지 확인해야 한다. 접지 건수만 늘거나 대기 사유 문구만 바뀌는 결과는 도착 처리 회복으로 보지 않는다.')

page('7 공중 대기 13편')
air=[r for r in U if r['phase']=='hold']
table(['운항','기체','목적지','대기 시간','고도 m','후속 미출발'],[[r['flight_id'],r['aircraft_id'],r['destination'],fmt(n(r,'hold_s')/3600,2),fmt(n(r,'altitude_m'),1),r['following_unstarted']] for r in air],[1.65,1.25,1.0,1.0,1.0,1.1],9)
p('시간 열은 정밀 근접 기록이 보존한 조종사 누적 hold_seconds를 시간 단위로 바꾼 값이다. 출발 이후 전체 경과, PSU 허가 대기, 지상 대기와 다르다. 고도는 궤적의 저장 값이며 지면 대비 안전 여유를 뜻하지 않는다.')
p('최종 13편의 속도는 모두 0m/s, SOC는 모두 0%로 기록됐다. 대표 에너지 모델이 기록 전용으로 동작한 상태에서 장시간 대기 좌표가 유지된 것이므로, 실제 기체가 그 시간 동안 체공할 수 있다고 해석할 수 없다.')

page('7 가산 접근 절차의 별도 정체')
table(['확인 항목','FPL001368','FPL001412'],[['기체','UAM0068','UAM0094'],['출발지와 목적지','상암에서 가산','사당에서 가산'],['실제 출발','16:51:34.9','17:09:13.4'],['최종 단계','hold','hold'],['누적 체공 대기 시간',fmt(n(next(r for r in U if r['flight_id']=='FPL001368'),'hold_s')/3600,2),fmt(n(next(r for r in U if r['flight_id']=='FPL001412'),'hold_s')/3600,2)],['관측 종료 GATE 점유','가산 0 / 6','가산 0 / 6'],['접지 및 GATE 완료','둘 다 없음','둘 다 없음']],[2.5,2.25,2.25])
p('FPL001412에는 approach_suspended가 617,341건 기록됐다. 전체 같은 종류의 622,316건 중 약 99.20%이며, 지정 대기점 도착과 접근 경로의 실제 이탈을 확인하는 사유가 반복된다. 이는 동일 편의 반복 상태 점검 수로, 독립 장애 61만 건을 뜻하지 않는다.')
p('가산에는 최종 주기 기체가 없으므로 이번 잔여 상태를 단순 GATE 포화로 설명하기 어렵다. 저장 사건은 접근 전환 조건에서 진전이 멈춘 정황을 보여준다. 특정 수치 조건이나 코드 결함을 단일 원인으로 확정하려면 목표점, 허가 상태, 경로 이탈 판정의 시간별 상태를 함께 재현해야 한다.')
h('재현 시험에서 분리할 조건')
p('두 기체의 대기 목표 도달, 접근 경로 이탈, 재진입 허가, 최종 FATO 허가를 각각 관측 변수로 남긴다. 여유 GATE가 있는 상태에서도 접지로 이어지지 않는 사례와 GATE가 가득 찬 사례를 분리해 정책 변경의 효과를 비교한다.')

page('8 미출발 계획과 기체 회전')
fig('unstarted',maxheight=3.9)
p('미출발 178편은 49대에 분포한다. 기체별 첫 미출발편을 보면 28대는 이륙 경로 또는 패드 점유, 11대는 접근 대기점 여유 확보를 기다렸다는 마지막 PSU 결정이 있다. 나머지 10대의 첫 미출발편에는 같은 결정 기록이 없다.')
p('출발 후 미완료 18대에 연결된 후속 미출발 계획은 27편이다. 이는 전체 미출발 178편의 일부이므로 모든 미출발을 공중·지상 잔여 18편의 직접 결과로 돌리지 않는다. 나머지는 기체별 선행편과 출발 자원, 목적지 접근 수용성을 추가로 연결해야 한다.')
p('전체 미출발편 중 마지막 PSU 결정이 없는 편은 139편이다. 후속 계획이 아직 신청 단계에 도달하지 않았을 가능성과 기록 범위의 한계를 구분하며, 이들을 사유가 확인된 39편과 같은 원인으로 일괄 분류하지 않았다.',size=10)

page('9 최소 분리거리 사례')
fig('minimum_case',maxheight=3.8)
table(['항목','관측값'],[['시각','누적 17:40:11.262'],['기체와 운항','UAM0010 FPL001452 / UAM0049 FPL001302'],['공간 위치','위도 약 37.53651°N 경도 약 127.03379°E'],['단계','순항 cruise / 대기 hold'],['최소 3차원 거리','1.655981m 수평 1.516031m 수직 0.666277m'],['동일 OD','두 편 모두 강남 VP013에서 성수 VP009로 운항']],[1.75,5.25])
p('두 편은 이후 모두 GATE 완료됐으나 근접 시점의 분리 수준은 별도 문제다. 완료율이 높아도 순항과 대기 경로가 만나는 구간의 안전한 분리가 자동으로 입증되는 것은 아니다.')
p('원 정밀 상태의 기체 쌍 중 최소를 사용했다. 반올림 궤적 재계산은 1.675734m로 약 2cm 차이다. 표본 사이 연속 최소와 기체 외형 충돌은 이 값으로 확정하지 않지만, 분리 절차의 우선 검토가 필요한 사례다.',size=10)

page('9 근접 표본의 분포와 해석')
fig('proximity_screen',maxheight=3.8)
table(['분석 기준','범위'],[['원 정밀 측정','104,247회 적어도 한 기체가 airborne인 쌍'],['원 정밀 최대 표본 간격','약 1.44초'],['보조 궤적 분석','두 기체 모두 climb cruise descent hold landing'],['보조 분석 조건','수평 120m 미만과 수직 45m 미만 동시 만족'],['보조 분석 결과','9,552개 쌍 표본 835개 기체 쌍'],['반올림 위치 간격','최대 1.5초 위경도 소수 7자리 고도 0.1m']],[1.9,5.1])
p('120m와 45m는 실행에 저장된 정책값으로 사용했다. 법적 인증 기준이나 운용 승인 기준으로 제시하지 않는다. 같은 두 기체가 연속 시각에 조건을 만족하면 여러 표본이 집계되므로 9,552를 독립 위험 사건 수나 초 단위 지속시간으로 바꾸지 않았다.')
p('서로 다른 FATO와 혼합 이착륙을 분리됐다고 가정한 정책 설정도 보존돼 있다. 후속 평가에서는 이런 가정이 실제 경로의 상대 위치와 함께 성립하는지 확인해야 한다.',size=10)

page('10 운용 주체별 절차 수행 결과')
table(['운용 기능','관측 근거','평가'],[['항공사 편성 및 출발 요청','1,964편 계획 1,786편 출발','미확정 도착 시각 2편과 잔여 수요 관리 필요'],['PSU 접근과 최종 허가','최종 도착 허가 1,773건','접지 1,773편 모두 허가 선행'],['버티포트 도착 처리','GATE 배정 1,768건 in_block 1,768건','접지 후 미배정 5편 복구 필요'],['조종사 단계 수행','takeoff 1,786건 pilot_failed 0건','실패 이벤트와 장시간 대기 해소를 구분'],['주변 교통 분리','traffic_advisory 18,653건','개입 기록 존재 최소거리 사례는 별도 보완'],['에너지 감시','고갈 718편 경고 기록','기록 전용이므로 제약 기반 결정은 미입증']],[1.6,2.55,2.85])
p('원시 사건에서 최종 접근 허가가 접지보다 늦은 경우, GATE 배정이 접지보다 이른 경우, in_block이 접지보다 이른 경우, 주요 완료 사건의 중복을 검사했다. 이 검사 범위에서는 위반이 없었다.')
p('사건 순서의 일관성은 절차 일부가 구현됐음을 뒷받침한다. 그러나 모든 계획이 종료됐는지, 대기가 안전하게 해소됐는지, 에너지 제약 아래 같은 결정을 할 수 있는지는 별도 평가 항목이다.')
p('여기서 운용 주체는 시뮬레이터의 기능 분담이다. 실제 항공사·PSU·버티포트 담당자의 업무량, 의사소통, 반응시간을 실측한 인적 수행 적합성 평가로 확대하지 않는다.',size=10)

page('11 에너지 조건과 운용 한계')
fig('energy',maxheight=3.7)
table(['항목','결과'],[['저잔량 경고','1,239편'],['임계잔량 경고','998편'],['고갈 경고 및 편별 에너지 부족','718편 각각 동일 편수'],['최종 공중 대기 기체','13대 모두 SOC 0%'],['모델과 정책','aerodt_representative_energy_v1 / record_only']],[2.3,4.7])
p('에너지 모델은 대표 추정값을 기록하는 용도다. SOC가 0%에 도달해도 비행·대기 계산이 이어지므로, 장시간 체공과 GATE 완료가 실제 에너지 제약 아래 가능한 운항이라는 결론을 만들지 않는다.')
p('후속 시험에서는 예비에너지와 충전 회전, 목적지 혼잡에 따른 우회·대체 착륙을 함께 적용해야 한다. 대기를 줄이는 정책이 완료율과 에너지 잔량, 분리 성능을 동시에 개선하는지 확인한다.',size=10)

page('12 저장 기록의 Cesium 관측')
fig('cesium_final','누적 44:16:42.5의 미완료 기체 18대와 해당 편의 관측 경로를 별도 Cesium 화면에서 표시했다. 화면 표시는 반올림 누적 시각 44:16:43이다.',maxheight=4.8)
p('저장 자료만 읽는 별도 화면에서 18개 시설과 마지막 활동 기체를 표시했다. 최종 표의 13대 대기와 5대 GATE 단계가 원시 궤적에 대응하고, WebGL을 사용하는 Cesium 렌더가 정상 동작하는지 확인했다.')
p('표식은 위치를 식별하기 위한 크기이며 기체의 물리적 외형이 아니다. 지형과 건물이 없는 화면이므로 도시 장애물과의 충돌 또는 장애물 제한표면 검증 결과로 사용하지 않는다. 거리와 성과 수치는 화면 픽셀이 아닌 원시 좌표와 사건에서 계산했다.')

page('13 개선 방향과 실행 우선순위')
table(['순서','개선 과제','확인할 변화'],[['1','1.656m 근접 사례의 순항 대기 경로 재현','분리 개입 시점 상대 궤적 최종 여유'],['2','가산 두 편의 대기 전환 조건 추적','대기점 도달 이탈 확인 재진입 접지 연속성'],['3','4개 포화 시설의 GATE 출발 경로 의존 관계 해소','접지 후 5편의 GATE 도착과 자원 회수'],['4','출발과 도착 수용성을 연결한 회전 조정','미출발 178편을 포함한 전 계획 배출'],['5','에너지 제약을 운항 결정에 적용','고갈 전 보류 대체 착륙 충전 결정'],['6','계획 미확정과 운용 종료 조건 개선','미확정 2편 차단 종료 시 잔여 상태 처리']],[.55,3.35,3.1])
p('개선안은 원인 가설과 연결한 비교시험으로 평가한다. 가산의 접근 조건과 네 시설의 GATE 포화는 같은 조치로 일괄 처리하기보다 각각 재현한 뒤 상호 영향을 살펴야 한다.')
p('각 비교에서는 기체·계획·초기 배치·모델·정책 버전을 고정하고 한 번에 한 요인을 변경한다. 완료율만 좋아지고 근접 표본이나 에너지 부족이 악화되는 경우를 놓치지 않도록 공동 지표를 유지한다.')
p('이번 보고서는 관측한 문제와 실행 전략을 제안한 것이다. 개선 효과가 이미 검증됐거나 실제 운용 승인이 가능하다는 의미는 아니다.',size=10)

page('13 후속 시험의 구체적 산출물')
table(['시험','고정 조건과 변화','제시할 결과'],[['원 실행 재현','동일 계획 1,964편 구성 버전 확보','22:08 이후 무진전과 196편 잔여 재현 여부'],['가산 접근 복구','여유 GATE 조건 대기 전환 조건 하나씩 검토','두 편의 상태 전이 시계열 접지 GATE 완료'],['GATE 회전 복구','4개 포화 목적지 순서 및 예약 정책 비교','점유 곡선 접지 대기시간 후속 출발'],['부하 수준 비교','낮은 수요부터 동일 비율로 단계 증가','완료율 동시 부하 지연 p95 잔여 해소시간'],['분리와 에너지','분리 정책과 제약 기반 에너지 적용','최소 거리 조건 미달 구간 최저 SOC 대체 운용'],['주체별 절차','기능별 요청 응답 누락과 지연 주입','요청 응답시간 절차 누락 복구 성공률']],[1.25,2.85,2.9],9.5)
p('완료 기준은 모든 편의 GATE 도착으로 유지하고, 운용 종료 시각의 완료율과 최종 배출 시각을 함께 보고한다. 계획 미확정·미출발·접지 후 대기를 제외해 분모를 줄이지 않는다.')
p('수치 판정 기준은 시험 전에 합의해 고정해야 한다. 예를 들어 종료 시각까지 미완료 0편, 잔여 상태 복구 확인, 에너지 예비량 유지처럼 결과에서 확인할 조건을 명확히 정의한다. 분리 기준은 적용할 운용 개념에 맞게 별도 정해야 한다.')
p('다양한 운항 조건의 안정성과 효율성을 검증하려면 복수 시드와 반복이 필요하다. 이번 1,964편은 단일 네트워크 실행 안의 여러 운항이며 독립된 1,964회 실험으로 취급하지 않는다.',size=10)

page('14 검증 결과와 적용 판단')
table(['검증 또는 판단','결과','의미'],[['원본 무결성','89개 보존 파일 해시 일치','원시 내용 보존'],['사건 CSV 대조','7,487항목 일치','시각과 상태 집계 정합'],['원시 궤적 전수 집계','2,643,835행 일치','저장 관측 범위 확인'],['절차 순서 검사','검사 항목 위반 0건','허가 접지 GATE 순서 일관성'],['현재 native 보조시험','2건 통과','현재 구현의 최종 접근 허가 확인'],['전일 계획 완결','미충족','관측 종료 196편 잔여'],['정체 해소','미확인','22시간 이상 추가 완료 없음'],['분리 및 에너지 적합성','추가 개선 필요','1.656m 근접 고갈 718편']],[2.0,2.2,2.8])
p('native 보조시험은 현재 설치된 구현에서 두 도착편의 최종 접근 허가와 FATO 점유를 검증한 별도 시험이다. 2·24 작업자 조건에서 각각 통과했다. 과거 서울 실행을 다시 수행한 결과나 1,964편 전체의 회귀 검증으로 합산하지 않는다.')
p('서울 수도권 네트워크에서 1,786편 출발과 1,768편 GATE 완료는 확인됐다. 그러나 계획시간 내 수요 처리, 장시간 잔여 해소, 분리거리, 에너지 제약이 동시에 충족됐다는 결론에는 도달하지 못했다.',bold=True)
p('후속 평가의 중심은 가산 접근 전환과 포화 시설 회전을 각각 복구하고, 그 과정에서 근접과 에너지 조건도 함께 개선되는지를 입증하는 데 둔다.')

page('부록 1 시설 좌표와 자원')
table(['시설 ID와 명칭','위도 °N','경도 °E','GATE','FATO'],[[p0['id']+' '+p0['name'],f"{p0['latitude']:.6f}",f"{p0['longitude']:.6f}",p0['gates'],len(p0['fatos'])] for p0 in ENV['ports']],[2.4,1.55,1.55,.75,.75],9)
p('좌표는 WGS84 십진도이며 설계 시설의 중심점이다. 플랫폼 높이·방향·FATO 역할은 앞의 3D 및 배치도 페이지에 함께 적었다. 원본 좌표와 경유점·종점·연결 정보는 별도 CSV로 제공한다.')
p('시설 명칭은 저장된 설계상의 이름이다. 확정된 도로명·지번 주소나 실제 부지 사용 승인을 나타내지 않는다. 주소가 필요한 대외 부지 명세에서는 중심점과 부지 경계를 공인 주소·지적 자료에 연결해야 한다.',size=10)

page('부록 2 지표의 정의와 분모')
table(['지표','정의와 해석'],[['출발','off_block 1,786편 GATE 출발 사건'],['접지','touchdown 1,773편'],['GATE 완료','in_block 1,768편'],['계획 종료 완료','in_block 시각 79,574초 이하 1,767편'],['전체 완료율','완료 편수 ÷ 계획 1,964편'],['접지 지연','양의 실제 접지−계획 접지 1,772편'],['GATE 지연','in_block 사건 late_s의 양의 값 1,768편'],['정시 접지','접지 지연 300초 이하 798 / 1,772편'],['체공 대기','정밀 기록의 조종사 reported_hold_seconds'],['PSU 대기','허가와 예측 슬롯의 hold_s 체공 대기와 별개'],['최소 표본 거리','동시 표본의 구면 수평거리와 고도차를 합성'],['근접 조건 미달','수평 120m 수직 45m 동시 미달 쌍 표본'],['takeoff 사건','native 조종기 시작 사건 실제 이륙 순간과 구분']],[1.9,5.1],9.5)
p('미완료편의 경과는 관측된 하한이며 미래 완료시간을 추정하지 않는다. 지연과 대기의 백분위는 편별 관측 분포로, 독립 반복실험의 신뢰구간을 뜻하지 않는다. 반올림 궤적과 원 정밀 근접의 표본 범위도 서로 구분한다.',size=10)

page('부록 3 원시 근거와 재현 정보')
table(['자료','식별 정보 또는 역할'],[['실행 ID','f7b650d57a75de67-525e41'],['원 실행 기록','simulation/scenarios/f7b650d57a75de67-525e41'],['원 정밀 근접','logs/runs/20260928T160128Z-ae4a0886'],['동결 수집','logs/runs/20261008T202006Z-4fb8d90c'],['보조 검증','logs/runs/20261008T202833Z-39c7bc86'],['분석 코드','project_support/seoul_run_report'],['편별 근거','tables/flights.csv 1,964편'],['잔여 목록','unfinished_flights.csv 18편 unstarted_flights.csv 178편'],['시설과 항로 좌표','vertiport_coordinates.csv design_nodes.csv design_fatos.csv design_links.csv'],['무결성 목록','inputs/manifest.json 파일 크기와 SHA256'],['그림 원본','figures 폴더 PNG 및 SVG']],[1.65,5.35],9)
p('재현 순서는 보존 입력 확인, analyze_run.py, plot_run.py, verify_run.py, build_report.py이다. 수집 스크립트는 기존 동결 입력을 덮어쓰지 않도록 구성했다. 표본 집계와 사건 판정은 별도 코드에서 다시 계산할 수 있다.')
p('원 기록의 시계·기체 상태·운항 제어는 변경하지 않았다. 원시 로그는 같은 바이트로 보존하고, 분석용 CSV와 그림은 그 복사본에서 작성했다. 서로 다른 날의 서울 단기시험이나 울산 실적을 이번 관측 결과에 합산하지 않았다.',size=10)

doc.save(DEST)
structure={'document':str(DEST),'expected_pages':len(pages),'page_headings':pages,'figures':figures,'tables':tables,'source_reference_sha256':inventory['sha256']}
(OUT/'report_structure.json').write_text(json.dumps(structure,ensure_ascii=False,indent=2),encoding='utf-8')
with zipfile.ZipFile(REF) as a,zipfile.ZipFile(DEST) as b:
    preserve=[r for r in inventory['parts'] if r['role']=='preserve']
    changes=[r['path'] for r in preserve if r['path'] not in b.namelist() or a.read(r['path'])!=b.read(r['path'])]
    assert not changes,changes
(OUT/'qa/template_fidelity.json').write_text(json.dumps({'status':'passed','preserve_only_parts':len(preserve),'changed_preserve_parts':changes,'reference_sha256':inventory['sha256'],'intentional_edits':['subject-specific body and expanded eighteen-facility content','header subject footer date core metadata','new figures and relationships'],'section_geometry_preserved':doc.sections[0]._sectPr.xml==Document(REF).sections[0]._sectPr.xml},ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(structure,ensure_ascii=False))

