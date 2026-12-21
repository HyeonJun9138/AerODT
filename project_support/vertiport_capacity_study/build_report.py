"""Build the Korean concept-design report from verified experiment outputs."""
from pathlib import Path
import json
import math
from docx import Document
from docx.shared import Cm,Pt,RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT,WD_CELL_VERTICAL_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE
from capacity_model import OUT,LAYOUTS

SUMMARY=json.loads((OUT/'summary.json').read_text(encoding='utf-8'))
RESULT={r['layout']:r for r in SUMMARY['key_results']}
META=json.loads((OUT/'experiment.json').read_text(encoding='utf-8'))
DOC=Document()
SECTION=DOC.sections[0]
SECTION.page_width=Cm(21);SECTION.page_height=Cm(29.7)
SECTION.top_margin=Cm(1.75);SECTION.bottom_margin=Cm(1.65)
SECTION.left_margin=Cm(1.8);SECTION.right_margin=Cm(1.8)
SECTION.footer_distance=Cm(.7)
for name,size in [('Normal',10.5),('Title',24),('Subtitle',12),('Heading 1',17),('Heading 2',12),('Caption',8.5)]:
    style=DOC.styles[name];style.font.name='Malgun Gothic';style.font.size=Pt(size);style.font.color.rgb=RGBColor(0,0,0)
    style.font.italic=False
    if name in ('Normal','Title','Subtitle','Caption'):style.font.bold=False
    rf=style.element.get_or_add_rPr();fonts=rf.find(qn('w:rFonts'))
    if fonts is None:fonts=OxmlElement('w:rFonts');rf.append(fonts)
    for tag in ('ascii','hAnsi','eastAsia','cs'):fonts.set(qn('w:'+tag),'Malgun Gothic')
    style.paragraph_format.space_after=Pt(8)
    style.paragraph_format.line_spacing=1.24
DOC.styles['Normal'].paragraph_format.widow_control=True
DOC.styles['Caption'].paragraph_format.line_spacing=1.15
DOC.styles['Caption'].paragraph_format.space_after=Pt(10)
for node in DOC.styles.element.xpath('.//w:pBdr'):
    node.getparent().remove(node)
footer=SECTION.footer.paragraphs[0];footer.alignment=WD_ALIGN_PARAGRAPH.RIGHT
field=OxmlElement('w:fldSimple');field.set(qn('w:instr'),'PAGE');footer._p.append(field)
DOC.core_properties.title='고밀도 UAM 운용을 위한 버티포트 배치와 공역 입출구 설계'
DOC.core_properties.subject='고정 PSU 교통관리 아래의 개념설계 비교'
DOC.core_properties.author='AeroDT'
FIGURE_NO=0


def p(text,bold=False):
    para=DOC.add_paragraph();run=para.add_run(text);run.bold=bold
    return para


def page(title):
    DOC.add_page_break();DOC.add_heading(title,level=1)


def sub(title):DOC.add_heading(title,level=2)


def table(headers,rows,widths=None):
    tbl=DOC.add_table(rows=1, cols=len(headers));tbl.alignment=WD_TABLE_ALIGNMENT.CENTER;tbl.autofit=False
    if widths is None:widths=[17.2/len(headers)]*len(headers)
    for i,w in enumerate(widths):tbl.columns[i].width=Cm(w)
    for i,value in enumerate(headers):tbl.rows[0].cells[i].text=str(value)
    for row in rows:
        for i,value in enumerate(row):
            if i==0:cells=tbl.add_row().cells
            cells[i].text=str(value)
    for ri,row in enumerate(tbl.rows):
        for ci,cell in enumerate(row.cells):
            cell.width=Cm(widths[ci]);cell.vertical_alignment=WD_CELL_VERTICAL_ALIGNMENT.CENTER
            pr=cell._tc.get_or_add_tcPr()
            shade=OxmlElement('w:shd');shade.set(qn('w:fill'),'233D53' if ri==0 else ('F0F4F7' if ri%2==0 else 'FFFFFF'));pr.append(shade)
            borders=OxmlElement('w:tcBorders')
            for side in ('top','left','bottom','right','insideH','insideV'):
                b=OxmlElement('w:'+side);b.set(qn('w:val'),'single');b.set(qn('w:sz'),'4');b.set(qn('w:color'),'D9D9D9');borders.append(b)
            pr.append(borders)
            margins=OxmlElement('w:tcMar')
            for side in ('top','left','bottom','right'):
                x=OxmlElement('w:'+side);x.set(qn('w:w'),'90');x.set(qn('w:type'),'dxa');margins.append(x)
            pr.append(margins)
            for para in cell.paragraphs:
                para.paragraph_format.space_after=Pt(3);para.paragraph_format.space_before=Pt(3);para.paragraph_format.line_spacing=1.15
                if ci>0 and len(str(cell.text))<30:para.alignment=WD_ALIGN_PARAGRAPH.CENTER
                for run in para.runs:
                    run.font.size=Pt(9);run.bold=(ri==0);run.font.color.rgb=RGBColor(255,255,255) if ri==0 else RGBColor(0,0,0)
        if ri==0:
            trpr=row._tr.get_or_add_trPr();hdr=OxmlElement('w:tblHeader');trpr.append(hdr)
        # Keep rows intact, while allowing tables to span pages when necessary.
        cant=OxmlElement('w:cantSplit');row._tr.get_or_add_trPr().append(cant)
    DOC.add_paragraph().paragraph_format.space_after=Pt(1)
    return tbl


def fig(name,width=17.1):
    global FIGURE_NO
    FIGURE_NO+=1
    para=DOC.add_paragraph();para.paragraph_format.keep_with_next=True
    para.paragraph_format.space_after=Pt(4)
    shape=para.add_run().add_picture(str(OUT/'figures'/f'{name}.png'),width=Cm(width))
    shape._inline.docPr.set('descr',SUMMARY['captions'][name])
    cap=DOC.add_paragraph(f'그림 {FIGURE_NO}  '+SUMMARY['captions'][name],style='Caption')
    return cap


def link(label,url):
    para=DOC.add_paragraph();para.paragraph_format.space_after=Pt(5)
    rel=para.part.relate_to(url,RELATIONSHIP_TYPE.HYPERLINK,is_external=True)
    h=OxmlElement('w:hyperlink');h.set(qn('r:id'),rel)
    run=OxmlElement('w:r');props=OxmlElement('w:rPr');color=OxmlElement('w:color');color.set(qn('w:val'),'225B87');props.append(color)
    run.append(props);t=OxmlElement('w:t');t.text=label;run.append(t);h.append(run);para._p.append(h)
    return para


def introduction():
    DOC.add_paragraph('고밀도 UAM 운용을 위한\n버티포트 배치와 공역 입출구 설계',style='Title')
    DOC.add_paragraph('고정 PSU 교통관리 아래의 개념설계 비교 보고서',style='Subtitle')
    p('2026년 10월 7일  |  공통 가정 기반 분석  |  시간당 이착륙 합계 기준')
    sub('설계 결론')
    p('고밀도 운용에는 FATO가 여러 갈래의 독립된 접근·출발 흐름에 연결되고, 그 흐름이 공통 합류점이나 횡단 유도로에서 다시 막히지 않는 배치가 유리하다. 우선 검토안은 독립된 2개 군 또는 4개 가지를 가진 배치이며, 주기장과 조업 자원을 군 사이에서 유연하게 사용할 수 있는 연결을 함께 확보해야 한다.',True)
    p('분산이라는 외형만으로 처리량이 늘지는 않는다. 독립 경로와 주기장 공동 배정이 가능한 집중형 대조군은 이번 고정 정책에서 분산형보다 높은 처리량을 보였다. 따라서 선정 기준은 모양의 이름보다 독립 경로 수, 충돌 자원의 공유 정도, 지상 자원의 활용 가능성이다.')
    table(['배치','작업량 상한','P0 모형 처리량'],[
        [RESULT[l]['name'],f"{RESULT[l]['upper_bound']:.0f} 회/시간",f"{RESULT[l]['throughput_180']:.1f} ± {RESULT[l]['throughput_ci95']:.1f}"]
        for l in ('compact','linear','twin','fan','compact_independent')],[7.1,4,6.1])
    p('위 모형 수치는 입출구 4개, 수요 180회/시간, 20회 반복의 평균과 95% 신뢰구간이다. 동일한 FATO 4개와 주기장 12개를 사용했다. 실측 처리량, 운항 승인 용량, 특정 기종의 인증 성능은 아니다.')
    p(f"4갈래 분산형은 공통 회랑형 대비 모형 처리량이 {RESULT['fan']['throughput_180']/RESULT['compact']['throughput_180']:.2f}배였지만, 수요 90회/시간에서도 도착 예약 지연 p95가 평균 {RESULT['fan']['arrival_p95_at90_min']:.1f}분이었다. 처리량 증가만으로 정시성까지 확보되었다고 판단해서는 안 된다.")

    page('1 분석 범위와 처리량의 정의')
    p('이 보고서는 동일한 PSU 예약 규칙 아래에서 버티포트 배치와 공역 접속 구조를 바꿨을 때 생기는 상대적인 차이를 분석한다. 기체의 공력 성능을 직접 예측하거나 실제 부지의 인허가 적합성을 판정하지 않는다. 형상을 자원 연결 구조로 표현한 개념설계 연구다.')
    table(['용어','이 보고서의 의미'],[
        ['FATO','최종 접근과 이륙에 쓰는 보호 영역. 계산에서는 FATO와 그 안의 TLOF를 하나의 이착륙 자원으로 표현한다.'],
        ['주기장','탑승·하기·점검·충전 등을 위해 기체가 머무는 지상 자원. 공역 입출구와 구별한다.'],
        ['양방향 접근 섹터 K','주 비교의 공역 입출구 수. 각 섹터를 도착과 출발이 시간 분리하여 공유한다. K=4는 입구 4개와 출구 4개가 각각 독립이라는 뜻이 아니다.'],
        ['1회 이동','착륙 1회 또는 이륙 1회. 한 기체가 착륙 후 재출발하면 2회다.'],
        ['처리량','관측 시간창 안에서 발생한 이착륙 사건 수를 시간으로 나눈 값.'],
        ['상한과 서비스 수준','자원 작업량의 이론 상한, 예약 모형의 처리량, 지연 기준을 만족한 수요를 따로 표시한다.'],
    ],[4.2,13])
    p('예를 들어 144회/시간은 균형 상태에서 도착 약 72회와 출발 약 72회를 합한 수치다. 한 버티포트의 수치를 노선 편수 또는 네트워크 전체 편수로 바로 바꾸면 중복 집계될 수 있다. 승객 처리량으로 환산할 때는 좌석 수·탑승률·회송편을 추가로 반영해야 한다.')
    p('PSU·전략적 분리·버티포트 운영자 용어는 항공정보포털의 정의를 참고했다. FAA UAM ConOps 2.0은 협력적 운용을 설명하는 개념서이며, 이 보고서의 초 단위 간격이나 예약 알고리즘을 규정한 문서가 아니다. [S1, S2]')

    page('2 고정한 PSU 명령과 책임')
    p('PSU는 모든 배치에서 같은 P0 정책을 사용한다. 운항자는 희망 도착 시각과 사용 방향을 제출하고, 버티포트 운영자는 FATO·주기장·유도로의 가용성을 제공한다. PSU는 통과 시간창과 대기를 결정하며, Pilot은 이를 반영한 조종 의도를 Runtime에 전달한다.')
    fig('02_psu_roles')
    table(['메시지 묶음','고정한 의미'],[
        ['계획 응답','선택 FATO·접근 섹터·주기장·도착 및 재출발 시간창을 함께 반환한다.'],
        ['출발 대기','목적지 자원이 확보되기 전 출발지에서 지연을 흡수한다.'],
        ['접근 및 이륙 허가','예약된 자원의 시간창과 일치할 때 절차를 진행한다.'],
        ['수행 불가와 변경','실제 운영에서는 재계획·취소·대체 착륙이 필요하다. 본 계산은 예정된 폐쇄 외의 실시간 실패를 생성하지 않는다.'],
    ],[4.2,13])
    p('이 역할 분담은 FAA의 PSU 지원 역할과 AeroDT의 PSU→Pilot→Runtime 경계를 참고한 연구 설정이다. 실제 관제 권한이나 법적 책임이 이 계산 때문에 PSU로 이전된다는 뜻은 아니다. NASA 고밀도 버티포트 개념서도 시설 자원 일정과 자동화의 필요성을 다룬다. [S2, S7, R1]')

    page('3 배치마다 바꾸지 않은 예약 알고리즘')
    p('방문 하나를 도착·주기장 체류·재출발의 묶음으로 처리한다. 요청된 도착 시각 순서로 예약을 확정하며, 이미 확정한 방문을 뒤로 밀어 전역 최적화하지 않는다. 뒤에 접수한 방문은 남은 빈 시간창에 들어갈 수 있어 실제 비행 순서까지 FCFS로 강제하지는 않는다.')
    table(['순서','P0 처리 규칙'],[
        ['1','사용 섹터와 연결 가능한 FATO 후보를 구한다.'],
        ['2','후보별로 접근 공역, FATO, 지상 이동 경로가 순차 사용 가능한 가장 이른 도착 시각을 찾는다.'],
        ['3','주기장 진입 뒤 회전시간을 더하고, 같은 FATO와 같은 섹터로 가장 이른 재출발 경로를 찾는다.'],
        ['4','주기장은 진입부터 실제 출발 지상이동 시작까지 연속 점유한다. 겹치면 도착 시각을 미뤄 다시 찾는다.'],
        ['5','도착 시각, 재출발 시각, FATO 번호, 주기장 번호의 사전순으로 후보를 선택한다.'],
        ['6','자원의 반개구간 [시작, 종료)을 예약하고 다음 요청을 처리한다. 동일 자원의 중첩 예약은 허용하지 않는다.'],
    ],[1.6,15.6])
    sub('지연을 어디에 두었는가')
    p('도착 예약 지연은 출발지에서 기다린다고 가정한다. 버티포트 상공에 체공 큐를 쌓아 처리량을 늘리지 않는다. 출발 지연은 회전 완료 후 주기장에서 기다리는 시간으로 계산하므로, 다음 도착에 필요한 주기장까지 막을 수 있다.')
    sub('현재 AeroDT 운항 정책과의 차이')
    p('현재 저장소 문서에는 접지 후 GATE 배정, GATE가 없을 때 FATO 점유 유지, 출발 FATO 보호 등의 정책이 있다. P0는 인프라 비교를 위해 도착 이전에 주기장과 재출발까지 예약하는 별도의 분석 정책이다. 현행 PSU를 그대로 실행한 처리량으로 인용해서는 안 된다. 실제 정책의 재현과 검증은 후속 실험이다. [R1]')

    page('4 공통 수치와 실험 설계')
    table(['항목','기준값','변경 또는 해석'],[
        ['FATO와 주기장','4개와 12개','모든 주 비교안 동일'],['기체','동일 유형','개별 기종의 실측 자료를 대입하지 않음'],
        ['공역 자원 점유','60초','민감도 45·60·90·120초'],['FATO 점유','이착륙 각각 75초','접근·접지 또는 이륙 준비를 추상화한 가정'],
        ['지상 이동','일반 30초','공통 유도로 45초, 순환형은 30초 구간 2개'],
        ['주기장 회전','600초','360·600·900·1200초 비교'],['접근 섹터 K','1·2·4·8개','모두 양방향 공유 섹터'],
        ['총 요청 수요','30·60·90·120·150·180회/시간','방문 도착률은 이 값의 절반'],
        ['수요 과정','포아송 방문 도착','동일 시드의 동일 요청을 배치 간 공유'],['기본 방향 분포','균등','최혼잡 방향 25·40·60·80% 비교'],
        ['반복과 관측','각 조건 20회, 요청 8시간','2~6시간의 4시간 창에서 처리량 집계'],
        ['수치의 지위','연구자 설정값','법정 분리 최소값이나 인증된 성능값 아님'],
    ],[4.2,5.2,7.8])
    p(f"주 실험은 7개 배치 × 4개 입출구 수 × 6개 수요 × 20개 시드로 {META['main_runs']:,}회다. 민감도 {META['sensitivity_runs']:,}회를 더해 총 {META['main_runs']+META['sensitivity_runs']:,}회를 계산했다. 시드는 1001~1020이며, 수요·방향·회전시간의 난수열을 분리했다.")
    p('지연은 요청 시각이 2~6시간에 속하는 방문을 끝까지 예약한 뒤 집계한다. 6시간 이후로 밀린 방문도 지연 통계에서 제외하지 않는다. 오류막대는 반복 평균의 95% t 신뢰구간이며, 모형·기상·기체 가정의 오차 범위가 아니다.')
    p('FATO 수와 주기장 수를 맞췄지만 부지 면적·공사비·보호 공역의 크기까지 같게 맞추지는 않았다. 물리적 모양과 접근 권한의 차이는 후속 GIS·공력 검증으로 확정해야 한다.')


def results_pages():
    page('5 비교한 버티포트 배치')
    fig('01_layouts')
    p('중앙집중 공통회랑형은 모든 접근이 하나의 보호 공역과 지상 목을 공유한다. 선형은 접근 방향을 나누되 지상 유도로 하나를 공유한다. Y형은 FATO를 벌려 놓아도 중심 합류 자원이 남는 경우다.')
    p('2군 분산형은 FATO 두 개와 주기장 여섯 개를 한 군으로 묶고, 4갈래 분산형은 FATO 하나와 주기장 세 개를 각 가지에 둔다. 순환형은 이와 같은 공역 연결에 단방향 지상 고리를 더한다. K가 줄어들면 연결 가능한 군을 합쳐 가용 자원을 배정한다.')
    p('그림의 원형 FATO 표시는 위치를 식별하는 기호다. 원형·사각형 포장면 자체의 처리량 우열을 시험한 것이 아니다. FATO 사이 거리, 안전구역, 다운워시와 복행 경로가 동시운용을 허용하는지는 별도로 검증해야 한다. [S3, S4]')

    page('6 이론 상한으로 병목을 먼저 찾는다')
    p('균형 수요에서 독립 FATO의 작업량 상한은 4×3600/75=192회/시간이다. 주기장 상한은 도착과 재출발을 함께 세어 2×12×3600/600=144회/시간이다. 접근 섹터 하나를 모든 이동이 60초씩 쓰면 해당 자원은 60회/시간을 넘을 수 없다.')
    fig('03_bound_heatmap')
    p('전체 상한은 FATO, 주기장, 공역, 지상 이동, 합류 자원 상한의 최솟값으로 제한된다. 실제 예약에는 자원을 같은 방문의 순서에 맞춰 연결해야 하므로 이 상한보다 낮아질 수 있다. 용량과 수요를 구별하고 공유 자원을 따로 제한하는 접근은 NASA 처리량 연구 및 터미널 스케줄링 연구를 참고했다. [S5, S6]')
    p('공통 공역이 남는 중앙집중형과 Y형은 K가 1에서 8로 늘어도 60회/시간 상한을 유지한다. 선형은 지상 45초 병목 때문에 80회/시간에 걸린다. 4갈래 분산형은 K=4에서 이미 주기장 상한 144에 도달하므로 K=8 증설은 상한을 더 높이지 않는다.',True)

    page('7 동일 수요에서 입출구 수를 바꾼 결과')
    fig('04_sim_heatmap')
    p('그림은 시간당 180회 이동을 요청하는 과부하 조건이다. 요청을 모두 제시간에 처리했다는 뜻이 아니라, 4시간 집계 구간에서 실제로 예약된 FATO 사건이 얼마나 발생했는지를 비교한다. 남은 요청은 출발지 대기 누적으로 드러난다.')
    p('입출구 1개에서는 그 자원을 모든 항공기가 공유하므로 FATO 분산의 이점이 제한된다. 독립 입출구를 늘린 뒤에도 전체 유도로가 공유되면 병목은 지상에 남는다. 따라서 입출구 수·FATO 수를 각각 늘린 효과를 합산하면 중복 평가가 된다.')
    p('4갈래 또는 순환형이 K=8에서 K=4보다 일부 나아질 수 있는 것은 같은 FATO 군으로 향하는 교통을 외부 섹터 둘로 나눠 공역 예약을 맞출 기회가 늘기 때문이다. 이는 새 FATO나 주기장이 생기는 효과와 다르며, 장기 작업량 상한은 계속 144회/시간이다.')

    page('8 비교 수치와 해석상의 경계')
    rows=[]
    for l in LAYOUTS:
        r=RESULT[l]
        rows.append([r['name'],f"{r['upper_bound']:.0f}",f"{r['throughput_180']:.1f} ± {r['throughput_ci95']:.1f}",f"{r['arrival_p95_at90_min']:.1f}"])
    table(['배치','상한\n회/시간','수요 180일 때\n처리 회/시간','수요 90일 때\n도착 p95 분'],rows,[5.3,2.8,4.7,4.4])
    p('모든 열은 K=4 기준이다. 처리량 열과 지연 열은 서로 다른 수요 조건이므로 같은 한 번의 운항 실적으로 합쳐 읽지 않는다. p95는 각 반복에서 구한 도착 예약 지연의 95백분위수를 20회 평균한 값이다.')
    sub('분산형의 이점')
    p(f"4갈래 분산형은 공통 회랑형보다 처리량이 {RESULT['fan']['throughput_180']-RESULT['compact']['throughput_180']:.1f}회/시간 높았다. 공통 합류 자원과 지상 목을 제거한 것이 이 차이의 직접적인 모형상 원인이다. Y형은 분산된 위치만 갖고 공통 합류점을 유지하므로 같은 효과를 내지 못했다.")
    sub('동일 상한이라도 다른 처리량')
    p('4갈래·순환형·집중 독립경로형의 작업량 상한은 모두 144회/시간이지만 예약 처리량은 다르다. 가지별 고정 주기장, 경로 점유 조합, 이미 확정한 재출발 슬롯이 빈 시간창의 활용을 제한하기 때문이다. P0보다 다른 예약 알고리즘이 항상 나쁘거나 좋다는 비교는 수행하지 않았다.')
    p('이 결과는 주어진 연결 구조가 원인인 조건부 결과다. 현실의 모든 중앙집중형에 50.7회/시간을, 모든 분산형에 114.1회/시간을 적용해서는 안 된다.',True)

    page('9 수요가 늘어날 때의 처리량 곡선')
    fig('05_throughput_load')
    p('수요가 충분히 낮을 때는 시설보다 수요가 처리량을 결정한다. 수요가 커지면 공유 공역과 유도로가 있는 배치부터 곡선이 평평해진다. 이후 수요 증가는 대부분 대기 증가로 바뀐다.')
    p('낮은 수요의 일부 반복에서 시간창 처리량이 명목 수요보다 높을 수 있다. 포아송 수요는 구간별 실제 요청 수가 흔들리고, 관측창 이전에 도착한 방문의 재출발이 관측창 안에 포함되기 때문이다. 8시간 전체의 기체 생성 또는 손실을 의미하지 않는다.')
    p('운용 계획에서는 목표 수요가 평탄해지는 구간에 들어가기 전 여유를 두어야 한다. 여유율 하나를 모든 부지에 공통 적용하기보다는 정시성, 방향 편중, 충전 변동과 폐쇄를 포함한 시간대별 검증으로 예약 한도를 정해야 한다.')

    page('10 높은 처리량과 짧은 대기는 별도 목표다')
    fig('06_delay_load')
    p('분산형의 처리량 개선이 지연 기준 만족을 자동으로 보장하지는 않는다. P0는 방문 단위 예약을 고정하고 가지별 주기장 수를 제한하므로, 특정 가지에서 발생한 수요 군집이 다른 가지의 빈 시설로 이동하지 못할 수 있다.')
    p('연구용 선별 기준은 도착 p95의 반복 평균에 대한 95% 신뢰구간 상단이 5분 이하이고, 출발지 누적 대기의 평균 증가가 시간당 방문 1건 이하인 조건이다. 시험한 수요 격자에서 통과한 최고값은 선형·2군·4갈래·순환형 30회/시간, 집중 독립형 60회/시간이었다. 공통회랑형과 Y형은 최저 시험 수요 30에서도 통과하지 못했다.')
    p('이 기준은 유한시간 모형의 선별 기준이다. 30과 60 사이를 촘촘히 탐색하지 않았고 30 미만은 시험하지 않았으므로, 이를 정확한 지속가능 용량이라고 부르지 않는다. 정시성을 목표로 삼는다면 배치 선정 이후 자원 공유와 예약 정책의 개선 효과를 별도 단계에서 검증해야 한다.')

    page('11 집중형이 유리해지는 반례')
    fig('07_counterexample')
    p('집중 독립경로 대조군은 모든 FATO가 모든 접근 섹터와 연결되면서 공통 충돌 자원을 만들지 않고, 12개 주기장 중 빈 곳을 공동으로 배정할 수 있다고 가정했다. 좁은 부지에서 쉽게 달성할 수 있는 조건은 아니지만, 분산이라는 외형의 효과와 자원 연결의 효과를 구별하는 데 필요하다.')
    p(f"이 대조군의 처리량은 {RESULT['compact_independent']['throughput_180']:.1f}회/시간으로, 4갈래 분산형의 {RESULT['fan']['throughput_180']:.1f}회/시간보다 높았다. 차이는 집중 자체의 우수성보다 주기장 풀링과 경로 선택권의 이점으로 해석해야 한다.")
    p('추천하는 실제 설계 방향은 독립 접근·출발을 가지별로 확보하면서도, 정상 운영에서 서로의 FATO를 횡단하지 않고 여유 주기장·정비·충전 자원을 공유할 수 있게 하는 것이다. 이 결합형은 이번 실험의 별도 시나리오로 계산하지 않았으므로 그 처리량을 단정하지 않는다.',True)

    page('12 어느 자원을 증설해야 하는가')
    fig('08_resource_limits')
    table(['현재 병목','우선 확인할 투자','먼저 늘려도 효과가 작은 항목'],[
        ['공통 접근 또는 합류','분리된 보호 공역과 통과 절차','FATO 포장면 수만 증설'],
        ['공유 유도로','분리 진출입, 우회 유도로, 횡단 제거','외부 공역 입출구만 증설'],
        ['주기장과 회전','주기장·충전·탑승 흐름 개선','입출구를 4개에서 8개로 증설'],
        ['방향별 수요 편중','경로 선택권과 군 사이 자원 연결','사용하지 않는 방향의 가지 증설'],
    ],[4.2,6.5,6.5])
    p('각 증설은 기존 병목을 없앤 뒤 다음 병목이 어디로 옮겨가는지 다시 평가해야 한다. 처리량 증분을 FATO당 고정값으로 가정한 비용 편익 계산은 이러한 순서를 놓친다.')


def design_pages():
    page('13 주기장과 충전 인프라의 역할')
    fig('09_stand_turn_heatmap')
    p('주기장은 항공기가 FATO에서 빠져나갈 수 있게 만드는 용량 자원이다. 같은 12개 주기장이라도 평균 회전시간이 10분에서 20분으로 늘면 지상 작업량 상한은 144에서 72회/시간으로 줄어든다. 충전 수요를 해결하지 않고 FATO만 분산하면 병목의 위치만 바뀔 수 있다.')
    sub('전력과 조업 시간을 함께 확인한다')
    p('예시로 방문당 충전 에너지를 80 kWh, 충전 효율을 90%라고 가정하면 총 144회/시간은 방문 72회/시간에 대응하므로 평균 전력은 72×80/0.9=6400 kW다. 이 값은 특정 기체의 소비량이 아니라 전력 설비 규모를 환산하는 가상 예시다. 동시 충전 피크, 냉각, 비상 전원, 충전기 고장은 별도로 더해야 한다.')
    p('탑승과 충전이 실제로 병행 가능한지에 따라 회전시간의 합산 방식이 달라진다. 보고서의 10분을 달성하려면 전력뿐 아니라 승객 동선·수하물·기체 점검·충전 연결과 해제의 작업 시간을 함께 계측해야 한다.')

    page('14 방향별 수요가 쏠릴 때')
    fig('10_imbalance')
    p('네 방향에서 고르게 유입되는 상황은 분산 자원을 고르게 쓰기 쉽다. 한 방향에 80%가 몰리면 그 방향의 공역과 배정된 주기장 군이 먼저 포화된다. 나머지 방향의 FATO가 비어 있어도 연결 권한이 없으면 사용할 수 없다.')
    p('4개의 완전 독립 공역 중 한 방향이 80%의 모든 이동을 담당하면, 그 섹터만으로도 전체 흐름에 60/0.8=75회/시간 상한이 생긴다. 4갈래형에서 그 방향의 주기장 3개가 고정되어 있으면 주기장 상한은 2×3×3600/600/0.8=45회/시간까지 낮아질 수 있다. 이 식은 실제 분포가 유지되는 균형 상태의 작업량 제한이다.')
    p('항로 설계는 지도상의 방향 수보다 시간대별 수요를 수용할 수 있는 대체 연결 수를 확보해야 한다. 연결을 추가할 때 중앙 교차점이 새로 생기면 다시 단일 병목이 될 수 있으므로, 우회와 재배정 경로의 충돌 구조를 함께 설계해야 한다.')

    page('15 간격을 줄이지 않고 용량을 늘리는 설계')
    fig('11_headway')
    p('이번 주 비교는 모든 배치에 60초의 같은 공역 자원 간격을 적용했다. 분산형이 유리한 이유를 안전 간격 완화에 두지 않았다. 45·90·120초는 불확실한 기체 성능·절차·기상 영향을 검토하기 위한 민감도 값이다.')
    p('공통 공역 한 곳의 상한은 간격 45초일 때 80, 60초일 때 60, 90초일 때 40, 120초일 때 30회/시간이다. 독립 경로가 여러 개면 전체 작업량을 나눌 수 있지만, 주기장과 FATO 상한이 더 낮으면 간격을 줄여도 개선이 작다.')
    p('다운워시·아웃워시, 실패 시 보호 영역, 복행과 출발의 경로 중첩을 확인하기 전에는 가까운 FATO를 서로 독립이라고 표시해서는 안 된다. FAA EB 105A의 DCA와 EASA의 장애물 없는 체적 개념은 이러한 물리적 검토의 필요성을 뒷받침한다. 적용 가능한 국내 기준과 기종 조건을 별도로 확인해야 한다. [S3, S4]')

    page('16 회전시간의 평균과 변동')
    fig('12_turnaround')
    p('회전시간의 평균을 늘리는 실험과 평균을 유지한 채 변동만 늘리는 실험을 분리했다. 변동 실험은 평균 600초의 로그정규분포이며 CV=0·0.3·0.6을 사용했다. 실제 조업 분포를 측정한 값은 아니다.')
    fig('13_variability')
    p('가지별 주기장 수가 적으면 긴 조업 한 건이 해당 가지의 다음 도착을 오래 막을 수 있다. 공동 배정 가능한 주기장, 장기 충전용 별도 구역, 고장 기체를 FATO에서 옮길 수 있는 경로를 설계해야 한다. 평균 시간만으로 계산한 상한과 변동을 포함한 결과를 함께 보아야 한다.')

    page('17 갈림길과 입출구 방향의 설계')
    fig('14_junction_direction')
    p('가지 수 증가와 충돌점 제거는 다른 조치다. Y형 합류는 여러 유입을 한 줄로 모으므로 합류 후 구간의 처리량을 넘지 못한다. X형 동일 고도 교차는 두 흐름이 같은 보호 영역을 순차 사용해야 한다. 진입각을 완만하게 하면 기하학적 제약을 줄일 수 있지만 합류 후 공통 구간의 병목은 남는다.')
    p('왼쪽 그래프는 같은 속도와 분리 거리에서 C=60×cos(교차각/2)회/시간을 계산했다. 0도 60, 90도 약 42.4, 120도 30이다. NASA의 이상화된 교차점 식을 설명하기 위한 별도 계산이며, 본 P0 실험에서는 실제 경로 각도에 따라 간격을 바꾸지 않았다. [S5]')
    p('오른쪽 그래프는 도착 비율 r과 전용 입구 a·출구 d에 대해 C≤min(60a/r, 60d/(1-r), 144)를 적용했다. 입구 1개·출구 1개는 균형 수요에서 공역 상한 120이며, 입구 2개·출구 2개는 지상 상한 144에 도달한다. 총 방향 수를 같게 비교할 때는 전용과 양방향 공유를 명시해야 한다.')
    p('수직 분리는 교차를 없앨 수 있는 후보지만 상승·강하 구간, 복행, 항법 오차와 비상 상황에서 다시 교차하지 않아야 한다. 층을 하나 추가했다는 이유만으로 독립 용량을 더하지 않는다.')

    page('18 폐쇄와 비정상 상황의 수용력')
    fig('15_closure')
    p('FATO 하나를 3.0~3.5시간에 폐쇄하고 이를 사전에 알려준 실험이다. 고정 연결을 가진 가지에서는 다른 가지의 여유를 쓰지 못해 지연이 커질 수 있다. 작업량이 다른 공통 자원에 이미 제한된 시설에서는 FATO 하나의 폐쇄가 평균 처리량에 작게 나타날 수도 있다.')
    p('그림은 4시간 평균이다. 폐쇄 중 30분의 순간 손실, 비상 도착 수용 여부, 복행 안전성을 대표하지 않는다. 예고 없는 장애가 발생한 뒤 기존 허가를 변경하는 동적 복구 알고리즘도 이 실험에 포함하지 않았다.')
    table(['확보할 구조','운영 측면의 목적'],[
        ['교차하지 않는 대체 접근','폐쇄 FATO로 들어오는 기체의 안전한 전환'],
        ['독립 복행 및 출발 경로','복행이 정상 출발 흐름 전체를 막는 상황 완화'],
        ['군 간 우회 지상경로','고장 기체 격리와 주기장 재배정'],
        ['공통 원인에서 분리한 설비','한 전원·통신·소방 장애로 모든 가지가 닫히는 상황 완화'],
    ],[6,11.2])

    page('19 부지 면적과 증설 순서의 절충')
    fig('16_land_and_upgrade')
    p('총 처리량이 큰 시설과 단위면적당 처리량이 큰 시설은 같지 않을 수 있다. 공통 회랑형 상한 60과 분산형 상한 144만 비교하면, 분산형 면적이 집중형의 2.4배보다 작을 때 분산형의 단위면적당 상한이 높다. 이 손익분기값은 부지 면적의 실제 추정이나 공사비 평가가 아니다.')
    p('예약 모형의 114.1과 50.7을 쓰면 같은 계산의 경계는 약 2.25배다. 이 값도 동일한 P0와 수요 조건에서만 유효하다. 보행거리·승객 환승시간·구조물 하중·소방 접근·전력 배선·소음 영향을 더하면 경제적 우열은 달라질 수 있다.')
    p('공통 회랑형에서 입출구만 늘리면 60회/시간 상한이 유지된다. 공역을 분리하면 지상 공통 목의 80이 다음 한계가 되고, 지상 병목까지 해소하면 주기장의 144가 한계가 된다. 인프라 투자안은 이러한 순서에 따른 추가 처리량을 기준으로 비교하는 것이 타당하다.')

    page('20 지형과 부지 형태별 설계 방향')
    fig('17_site_edges')
    table(['부지 조건','우선 검토 형태','추가 확인 사항'],[
        ['개방 평지','2군 또는 4갈래 분산','여러 보호 공역·군 간 지상 우회·소음 영향'],
        ['하천변의 긴 띠형','선형 또는 양단 분산','좁은 유도로 공유를 피하고 실제 허용 접근 방향 확인'],
        ['도심 협곡 또는 한 면만 개방','개방면을 향한 배치','FATO 증가보다 공통 접근 한계와 주변 장애물 확인'],
        ['옥상 또는 높은 구조물','모서리 분산 또는 분리 군','다운워시 재순환·풍향·피난·하중·엘리베이터 수용력'],
        ['구릉과 산지 인접','가능한 방향에 맞춘 비대칭','DEM·장애물·고장 시 경로·난류·소음 민감지'],
        ['여러 부지가 떨어진 거점','분산 거점 네트워크','단일 버티포트의 배치 문제와 구분하여 항로 공유 및 회송 검토'],
    ],[4,5.1,8.1])
    p('지형이 한 방향만 열어 준다면 갈래가 많은 도면을 그려도 유효 입출구가 늘지 않는다. 계절별 풍향과 주변 시설을 포함해 독립 보호 영역을 실제로 확보할 수 있는 방향을 먼저 정하고 그 결과에 맞춰 FATO를 배치해야 한다. 그림은 GIS 결과가 아닌 정성적 설계 분류다.')

    page('21 인프라와 항로가 함께 제공해야 할 조건')
    table(['설계 항목','인프라 측 지원','항로 및 PSU 입력 측 지원'],[
        ['FATO 독립성','안전 영역·DCA·조업 동선 분리','복행·접근·출발의 충돌 자원 목록'],
        ['지상 진출입','FATO 횡단 없는 접근, 우회로','지상 자원 점유시간과 예약 가능 구간'],
        ['주기장','짧은 회전과 긴 충전 체류 분리','도착 전 수용 가능성과 재출발 예상시간'],
        ['방향 수요','군 사이 사용 가능한 여유 자원','시간대별 수요, 대체 섹터, 우회 비용'],
        ['공중 갈림길','분기별 실질 가용 방향 확보','공통 합류 제거, 교차 최소화, 단계별 간격'],
        ['전력과 조업','피크 충전·냉각·인력 수용력','회전시간 분포와 설비 정지 영향'],
        ['고장 격리','폐쇄 범위 최소화, 대피·소방 접근','비상 도착·복행을 위한 예약 여유'],
        ['정보 품질','점유·폐쇄·복구 예상의 최신 보고','만료 시각·버전·수신 확인·수행 불가 처리'],
    ],[3.1,7,7.1])
    p('PSU가 동일한 명령 규칙을 사용해도 시설이 제공하는 선택지가 적으면 명령은 대기로 귀결된다. 고밀도 인프라의 역할은 명령 빈도를 늘리는 것이 아니라, 같은 안전 제약을 지키면서 선택 가능한 충돌 없는 시간창과 경로를 늘리는 데 있다.')
    p('형상 비교에서는 가장 짧은 지상 이동거리만 최적화하지 않는다. 거리가 조금 늘어도 공유 자원의 점유를 줄이면 총 지연이 낮아질 수 있다. 반대로 우회로가 공통 고리나 교차점을 새로 만들면 그 점의 수용력을 포함해야 한다.')

    page('22 목표 처리량을 설계 요구로 바꾸는 예시')
    p('총 120회/시간을 목표로 하고 각 자원의 작업량 사용률을 80% 이하로 시작 설계한다고 가정한다. 80%는 인증 기준이 아니라 초기 용량 여유를 설명하기 위한 연구용 값이다. 실제 수치는 지연 기준과 안전 검증으로 정해야 한다.')
    table(['자원','필요 수 계산','초기 검토값'],[
        ['독립 FATO','120×75 / (3600×0.8)','올림하여 4개'],
        ['독립 양방향 접근 자원','120×60 / (3600×0.8)','올림하여 3개 이상'],
        ['10분 회전 주기장','120×600 / (7200×0.8)','올림하여 13개 이상'],
        ['4개 동일 군으로 배분','13개를 동일 크기로 나눔','군별 4개라면 총 16개'],
    ],[5,7.2,5])
    p('이 예시는 작업량만 확인한 필요조건이다. 13개 또는 16개 주기장으로 120회/시간의 지연 목표를 실제 달성했다는 실험 결과는 없다. 수요가 편중되면 전체 개수보다 해당 방향에 연결된 FATO·주기장 수가 더 중요해진다.')
    sub('권장하는 기본 구성')
    p('부지가 허용하면 먼저 2개의 독립 운용 군을 확보하고, 수요 방향과 보호 공역이 확인된 경우 4개 가지로 확장한다. 각 군은 다른 FATO를 횡단하지 않는 도착·출발 지상 경로를 갖추며, 정상 흐름과 분리된 우회 연결로 주기장과 장기 체류 자원을 공유할 수 있어야 한다.')
    sub('보고서에 사용할 수 있는 결론 문장')
    p('고밀도 UAM 운용에서는 FATO를 하나의 합류 공역과 공통 지상 목에 집중 연결하는 배치보다, 접근·출발 흐름과 지상 이동의 충돌을 분리하는 분기형 배치가 유리하다. 다만 효과는 분기 수 자체가 아니라 독립 보호 공역, 주기장 회전 수용력, 방향별 수요 분산과 군 사이 자원 공유가 함께 확보되는 경우에 나타난다.',True)

    page('23 해석 한계와 다음 검증 단계')
    p('모형은 연속시간 자원 예약 계산이다. 기체가 실제로 날지 않으며 공역 자원의 독립성·점유시간을 입력으로 받는다. 4 FATO와 한 가지당 주기장 3개라는 조건, 동일 섹터로 도착과 재출발을 묶는 규칙, 재최적화하지 않는 P0가 결과에 영향을 준다. 일반적인 배치 최적해를 증명한 결과가 아니다.')
    table(['단계','필요한 입력과 검증','판단 기준'],[
        ['물리 보정','기체별 접근·이륙·유도·택시·회전의 실측 또는 native 비행시간','75초·60초 등 입력값의 대체'],
        ['공간 검증','FATO 보호구역·DCA·장애물·풍향·복행 경로','독립 자원 가정의 유지 또는 병합'],
        ['수요 현실화','시간대별 OD·편중·회송·기체 혼합·장기 충전','항공기와 주기장 재고의 시간대별 보존'],
        ['정책 재현','현재 AeroDT PSU를 고정한 7개 배치 재실험','처리량·p95·대기 증가·FATO 잔류'],
        ['비정상 상황','갑작스러운 폐쇄·기체 고장·복행·전력 및 통신 장애','허가 변경과 안전한 수용·복구'],
        ['경제와 환경','부지 면적·구조·전력·소음·접근 교통 비용','처리량과 지연에 대한 비용 편익'],
    ],[3.1,8.8,5.3])
    p('현 단계에서 확인한 것은 예약 자원 중첩 금지, 방문별 도착과 재출발 대응, 최소 회전시간, 알려진 작업량 병목, 같은 자원 그래프의 동등성이다. 이 검사들이 통과해도 항공기 간 물리적 분리나 다운워시 안전성이 검증된 것은 아니다.')
    p('저장소 기준선 검사에서는 native 최종 착륙 2건과 FATO 배정 1건이 통과했다. 별도 읽기 전용 Cesium 장면에서 기존 VP001 시설 모델 16개가 준비되고 실패·콘솔 오류가 없음을 확인했다. 이는 기본 실행·표시 확인이며, 이 보고서의 고밀도 처리량을 실제 비행으로 검증한 증거와 구별한다.')


def references():
    page('24 근거 문헌과 재현 자료')
    refs=[
        ('S1','항공정보포털 UAM 용어정의','PSU·전략적 분리·FATO·버티포트 운영자 정의','https://www.airportal.go.kr/airplane/uamDefine.do'),
        ('S2','FAA Urban Air Mobility Concept of Operations 2.0 2023','4.3.2~4.3.4의 운항자·PIC·PSU 역할. 개념서이며 P0를 규정하지 않음','https://www.faa.gov/sites/faa.gov/files/Urban-Air-Mobility-Concept-of-Operations-2.0.pdf'),
        ('S3','FAA Engineering Brief 105A Vertiport Design 2024','2.5의 다운워시·아웃워시 주의 영역 및 접근·지상 시설 검토','https://www.faa.gov/airports/engineering/engineering_briefs/eb_105a_vertiports'),
        ('S4','EASA Prototype Technical Design Specifications for Vertiports 2022','기체 성능에 연결한 장애물 없는 체적 개념','https://www.easa.europa.eu/en/document-library/general-publications/prototype-technical-design-specifications-vertiports'),
        ('S5','Lee 등 Estimating Throughput for Urban Air Mobility Operations 2023','NASA NTRS 20230006334, IV절 식 2~5의 FATO·항로·교차점 상한','https://ntrs.nasa.gov/api/citations/20230006334/downloads/20230006334_AIAA_Aviation_2023_Throughput_Estimation_HanbongLee_paper_final.pdf'),
        ('S6','Saxena 등 Vertiport Terminal Scheduling and Throughput Analysis for Multiple Surface Directions','arXiv 2408.01152 v3 2025. 지상·TLOF·주기장 통합 일정과 상한. 본 P0는 해당 MILP를 구현한 것이 아님','https://arxiv.org/abs/2408.01152v3'),
        ('S7','NASA High Density Automated Vertiport Concept of Operations 2021','NTRS 20210016168, 1.3.4의 고밀도 Air Metro와 자원 일정 개념. 제시 용량은 운용 구상이며 실측값이 아님','https://ntrs.nasa.gov/api/citations/20210016168/downloads/20210016168_MJohnson_VertiportAtmtnConOpsRprt_final_corrected.pdf'),
    ]
    for sid,title,note,url in refs:
        link(f'[{sid}] {title}',url)
        para=p(note);para.paragraph_format.space_after=Pt(7);para.runs[0].font.size=Pt(9)
    p('[R1] AeroDT 저장소: project_support/docs/architecture/PSU_PILOT_ICD.md, BOUNDARIES.md 및 test_fato_admission_capacity.py. 2026년 10월 7일 작업 트리를 읽어 현재 운항 경계를 확인했다.')
    p('문헌 열람일은 2026년 10월 7일이다. 본 보고서의 초 단위 간격·회전시간·배치별 공유 자원은 연구자 설정이며, 문헌에서 그대로 가져온 인증 수치가 아니다.')

    page('25 재현 방법과 자원 연결 명세')
    table(['배치','공유 공역','지상 자원','주기장 배정'],[
        ['집중 공통','전 FATO 공통 60초','전 FATO 공통 45초','12개 공동'],
        ['선형','K개 섹터별 60초','전 FATO 공통 45초','12개 공동'],
        ['Y 공통합류','전 FATO 공통 60초','FATO별 30초','12개 공동'],
        ['2군 분산','2개 군별 60초와 섹터','FATO별 30초','군별 6개'],
        ['4갈래 분산','섹터별 60초','FATO별 30초','가지별 3개'],
        ['단방향 순환','섹터별 60초','연속 고리 구간 2개 각 30초','가지별 3개'],
        ['집중 독립','섹터별 60초','FATO별 30초','12개 공동'],
    ],[3.4,4.6,4.6,4.6])
    p('K=4 기준 표다. K=1에서는 모든 FATO와 주기장을 하나의 연결 군으로 사용한다. K=2의 4갈래·순환형은 두 군으로 묶으며, K=8은 한 FATO 군에 섹터 두 개를 연결한다. 집중 독립형은 모든 섹터가 모든 FATO를 선택할 수 있다. 군과 자원 ID 매핑은 함께 제공한 코드가 정확한 명세다.')
    sub('실행 순서')
    p('저장소 루트에서 아래 세 스크립트를 순서대로 실행한다. Python 환경에는 numpy, matplotlib, python-docx와 Pillow가 필요하다. 파일 경로는 저장소 기준 상대 경로이며, 분석 코드는 운항 Runtime과 분리되어 있다.')
    for cmd in ['python project_support/vertiport_capacity_study/capacity_model.py',
                'python project_support/vertiport_capacity_study/plot_study.py',
                'python project_support/vertiport_capacity_study/build_report.py']:
        para=p(cmd);para.runs[0].font.name='Consolas';para.runs[0].font.size=Pt(8.5)
    sub('제공 파일')
    p('Word 보고서와 동일 내용의 PDF, PNG·SVG 그림 17개씩, main_runs.csv와 sensitivity_runs.csv의 전체 반복 결과, main_summary.csv, 배치별 예시 방문 일정, experiment.json, model_validation.json, 분석 코드 및 출처 목록을 제공한다. ZIP의 manifest에는 각 파일의 크기와 SHA256 해시가 들어 있다.')
    p('원자료 CSV는 관측 비행 로그가 아니라 계산된 예약 결과다. 기본 실험과 민감도에서 어떤 가정이 달라졌는지는 각 행의 설정 열과 experiment.json으로 추적할 수 있다.',True)
    (OUT/'sources.json').write_text(json.dumps([{'id':r[0],'title':r[1],'use':r[2],'url':r[3],'accessed':'2026-10-07'} for r in refs],ensure_ascii=False,indent=2),encoding='utf-8')


def main():
    introduction();results_pages();design_pages();references()
    path=OUT/'vertiport_capacity_report_20261007.docx';DOC.save(path)
    print(json.dumps({'document':str(path),'figures':FIGURE_NO,'tables':len(DOC.tables),'pages_planned':26},ensure_ascii=False))


if __name__=='__main__':main()
