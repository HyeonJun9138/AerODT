"""Editable Korean Word design report; layouts and route figures are embedded PNGs."""
import io
from collections import Counter

from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.enum.text import WD_ALIGN_PARAGRAPH
from PIL import Image

from .design_reports import distance

ROLE = {'takeoff': '이륙', 'landing': '착륙', 'both': '겸용'}


def document_bytes(snapshot, assets):
    doc = Document()
    section = doc.sections[0]
    section.page_width, section.page_height = Inches(8.5), Inches(11)
    section.top_margin = section.bottom_margin = Inches(.6)
    section.left_margin = section.right_margin = Inches(.65)
    section.footer_distance = Inches(.25)
    for grid in list(section._sectPr.findall(qn('w:docGrid'))):
        section._sectPr.remove(grid)
    for border in list(doc.styles.element.xpath('.//w:pBdr')):
        border.getparent().remove(border)
    for name, size in [('Normal', 10), ('Title', 27), ('Subtitle', 12), ('Heading 1', 18), ('Heading 2', 12), ('Caption', 9)]:
        style = doc.styles[name]
        style.font.name = '맑은 고딕'
        style._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '맑은 고딕')
        style.font.size, style.font.color.rgb = Pt(size), RGBColor.from_string('173E4D')
        style.paragraph_format.line_spacing = Pt(size * 1.25)
        style.paragraph_format.space_after = Pt(7)
        style.paragraph_format.space_before = Pt(0)
        snap = OxmlElement('w:snapToGrid')
        snap.set(qn('w:val'), '0')
        style._element.get_or_add_pPr().append(snap)
    doc.styles['Title'].font.color.rgb = RGBColor(0, 0, 0)
    doc.core_properties.title = snapshot['title']
    doc.core_properties.author = 'AeroDT'
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    footer.add_run('AeroDT  |  ').font.size = Pt(8)
    field = OxmlElement('w:fldSimple')
    field.set(qn('w:instr'), 'PAGE')
    footer._p.append(field)

    def p(text, style=None):
        return doc.add_paragraph(str(text), style)

    def page(title):
        result = p(title, 'Heading 1')
        result.paragraph_format.page_break_before = True

    def table(headers, rows, widths, size=9.5):
        t = doc.add_table(rows=1, cols=len(headers))
        t.autofit = False
        for col, width in zip(t.columns, widths):
            col.width = Inches(width)
        for cell, text in zip(t.rows[0].cells, headers):
            cell.text = str(text)
        repeat = OxmlElement('w:tblHeader')
        t.rows[0]._tr.get_or_add_trPr().append(repeat)
        for values in rows:
            for cell, text in zip(t.add_row().cells, values):
                cell.text = str(text)
        for ri, row in enumerate(t.rows):
            row._tr.get_or_add_trPr().append(OxmlElement('w:cantSplit'))
            for cell, width in zip(row.cells, widths):
                cell.width = Inches(width)
                if ri == 0 or ri % 2 == 0:
                    shade = OxmlElement('w:shd')
                    shade.set(qn('w:fill'), 'E9F0F3' if ri == 0 else 'F6F8F9')
                    cell._tc.get_or_add_tcPr().append(shade)
                for paragraph in cell.paragraphs:
                    paragraph.paragraph_format.space_after = Pt(3)
                    paragraph.paragraph_format.space_before = Pt(3)
                    paragraph.paragraph_format.line_spacing = Pt(size * 1.18)
                    for run in paragraph.runs:
                        run.font.size, run.bold = Pt(size), ri == 0
        p('')

    def picture(name, caption):
        q = doc.add_paragraph()
        # Inline figures need an automatic line box; the text style uses exact points.
        q.paragraph_format.line_spacing = 1.0
        q.paragraph_format.space_after = Pt(2)
        q.paragraph_format.keep_with_next = True
        q.alignment = WD_ALIGN_PARAGRAPH.CENTER
        with Image.open(io.BytesIO(assets[name])) as image:
            width = min(7.18, 6.1 * image.width / image.height)
        shape = q.add_run().add_picture(io.BytesIO(assets[name]), width=Inches(width))
        shape._inline.docPr.set('descr', caption)
        p(caption, 'Caption')

    ports = snapshot['ports']
    sections = snapshot['sections']
    nodes = [n for s in sections for n in s['nodes']]
    fatos = [f for s in sections for f in s['fatos']]
    links = [l for s in sections for l in s['links']]
    p(snapshot['title'], 'Title')
    p('버티포트, 계획 항로, 위치 좌표', 'Subtitle')
    p(f"설정 추출 시각 {snapshot['created_at']}  |  AeroDT")
    p('현재 저장된 운용 환경을 바탕으로 작성한 설계 자료이다. 시설 형상은 AeroDT 모델 라이브러리의 배치를, 항로는 저장된 연결망을 사용한다. 선택 범위의 좌표와 그림 원본은 별도 자료 묶음에 포함한다.')
    table(['항목', '추출 범위'], [
        ['선택 시설', f'{len(ports)}곳, ' + ' / '.join(sorted({v.get('group') or '미분류' for v in ports}))],
        ['FATO / 주기장', f"{len(fatos)}개 / {sum(v['gates'] for v in ports)}개"],
        ['항로 지점 / 연결', f'{len(nodes)}개 / {len(links)}개'],
        ['항로망', f'{len(sections)}개 구성요소, 연결망별 지도 분리'],
        ['원본 연결 진단', f"제외된 연결 {snapshot['source_counts']['dropped_links']}개 / 문제 연결 {snapshot['source_counts']['problem_links']}개"],
    ], [1.8, 5.4])
    p('자료를 읽는 기준', 'Heading 2')
    p('위도와 경도는 WGS84이며 표는 소수점 6자리, CSV, JSON은 저장 정밀도를 보존한다. AGL은 지면 위 높이, MSL은 절대고도이다. 데크 높이와 데크 위 이륙, 착륙 높이는 별도 값이다.')
    p('일부 시설을 선택하면 선택 FATO에 연결된 항로 지점 구성요소 전체를 포함하고, 미선택 시설의 FATO는 제외한다. 전체 선택은 미연결 항로 지점도 포함한다. F 순항 연결은 경로 탐색에서 양방향, C 상승과 G 강하는 저장 방향을 따른다.')
    p('시군 표기는 저장된 단순화 행정경계로 판정한 위치 참고값이다. 부지의 확정 도로명과 지번주소가 아니다. 실비행 궤적, 운항 승인, 지형 및 장애물 여유 검증을 의미하지 않는다.')
    p('시설 그림은 실제 Cesium 모델을 지면 0 m와 흰 배경에서 렌더링한다. 배치도는 설계 방향으로 정렬하며 북쪽 화살표와 길이 눈금을 표시한다. FATO: 이륙 청록 / 착륙 주황 / 겸용 보라. G: 주기장. 황토 사각형: 충전 설비.')
    if snapshot['kind'] != 'vertiports':
        for si, group in enumerate(sections, 1):
            page(f"항로망 {si}  {group['label']}")
            p(f"시설 {len(group['ports'])}곳, 항로 지점 {len(group['nodes'])}개, FATO {len(group['fatos'])}개, 연결 {len(group['links'])}개")
            picture(f'figures/network_{si:03}.png', f"그림 {si}  저장된 계획 항로, 지도 표시는 시설 ID 기준, 밀집된 ID는 위치 목록 참조")
            counts = Counter(l['segment'] for l in group['links'])
            points = {n['id']: n for n in group['nodes'] + group['fatos']}
            km = sum(distance(points[l['from']], points[l['to']]) for l in group['links'] if l['segment'] == 'F') / 1000
            p(f"C 상승 {counts['C']}개, F 순항 {counts['F']}개, G 강하 {counts['G']}개\nF 연결 수평 길이 합계 {km:.2f} km. 개별 비행 거리와 구분한다.")
            p('지도 경계: SGIS / vuski CC BY 4.0 / AeroDT 표시용 가공. 계획망의 좌표와 속성은 동일 스냅샷에서 추출했다.', 'Caption')
    for start in range(0, len(ports), 18):
        page(f'시설 위치 목록  {start + 1}–{min(start + 18, len(ports))}')
        table(['ID / 저장 명칭', '위도 °', '경도 °', '좌표 기준 시군'], [
            [v['id'] + ' / ' + v['name'], f"{v['latitude']:.6f}", f"{v['longitude']:.6f}", v['location_reference']]
            for v in ports[start:start + 18]], [2.1, 1.2, 1.2, 2.7], 9)
    if snapshot['kind'] != 'routes':
        for i, v in enumerate(ports, 1):
            page(f"{v['id']}  {v['name']}")
            p(f"{v.get('group') or '미분류'}  |  {v['location_reference']}\nWGS84  {v['latitude']:.6f}°, {v['longitude']:.6f}°")
            picture(f'figures/figure_{i:03}.png', f"{v['id']}의 실제 3D 모델과 설계 배치도")
            layout = v['layout']
            dimensions = layout['dimensions']
            platform = layout['platform']
            roles = Counter(f['role'] for f in v['fatos'])
            table(['설계 항목', '저장값 및 파생 치수'], [
                ['배치', layout.get('pattern_label', v['pattern'])],
                ['기준 기체', f"D {v['vehicle_d_m']:g} m"],
                ['데크 평면 치수', ' × '.join(f'{x:g}' for x in platform['size_m']) + ' m'],
                ['데크 / 기준면', f"높이 {v['platform_height_m']:g} m, {v['ground_reference']}"],
                ['방향', f"{v['heading_deg']:g}°"],
                ['FATO', ', '.join(f'{ROLE.get(k, k)} {n}개' for k, n in roles.items())],
                ['주기장 / 충전 설비', f"{v['gates']}개 / {len(layout.get('chargers', []))}개"],
                ['FATO / 주기장 지름', f"{2 * dimensions['fato_radius_m']:g} m / {2 * dimensions['gate_radius_m']:g} m"],
                ['유도로 폭 / 안전 여유', f"{dimensions['taxiway_width_m']:g} m / {dimensions['safety_margin_m']:g} m"],
                ['데크 위 이륙 / 착륙 높이', f"{v['takeoff_height_m']:g} m / {v['landing_height_m']:g} m"],
                ['로컬 형상 및 설비 중심', 'snapshot.json / facility_coordinates.csv 참조'],
            ], [2.2, 5.0])
            p('시설 중심, FATO 끝점, 주기장과 충전 설비 좌표를 구분한다. 모델의 로컬 좌표를 위경도로 변환한 근사값은 측량 좌표가 아니다. 시설의 실제 지형과 도시 배경은 이 그림에서 제외했다.', 'Caption')
    if snapshot['kind'] != 'vertiports':
        for start in range(0, len(nodes), 24):
            page(f'항로 지점 좌표  {start + 1}–{min(start + 24, len(nodes))}')
            table(['ID / 명칭', '위도 °', '경도 °', '높이 m', '기준'], [
                [n['id'] + '\n' + str(n.get('name', '')), f"{n['latitude']:.6f}", f"{n['longitude']:.6f}", f"{n.get('altitude_m', 0):g}", str(n.get('altitude_reference', '')).upper()]
                for n in nodes[start:start + 24]], [2.6, 1.3, 1.3, 1.1, .9], 8.5)
    for start in range(0, len(fatos), 24):
        page(f'FATO 끝점 좌표  {start + 1}–{min(start + 24, len(fatos))}')
        table(['시설 / FATO', '역할', '위도 °', '경도 °'], [
            [f["vertiport"] + ' / ' + f['fato'], ROLE.get(f['role'], f['role']), f"{f['latitude']:.6f}", f"{f['longitude']:.6f}"]
            for f in fatos[start:start + 24]], [2.2, 1.2, 1.9, 1.9])
    page('출처와 추출 자료')
    p('AeroDT 저장 시설과 항로 설정, digital_twin/model_library의 vertiport_layout 및 route_network, 실제 Cesium 버티포트 시각화 모듈을 사용했다. 현재 스냅샷의 복사본으로 작성하며 운항 상태를 변경하지 않는다.')
    p(f"추출 시각: {snapshot['created_at']}\n설계 식별 해시: {snapshot['revision']}")
    p(snapshot['boundary_source'].get('attribution', 'SGIS / vuski 행정경계'))
    p(snapshot['boundary_source'].get('url', 'https://github.com/vuski/admdongkor'))
    p('경계 라이선스: https://creativecommons.org/licenses/by/4.0/\nSGIS 원자료: https://sgis.kostat.go.kr\n3D 엔진: https://cesium.com/platform/cesiumjs/')
    table(['파일', '내용'], [
        ['report.docx', '편집 가능한 본문, 표와 그림을 포함한 Word 보고서'],
        ['figures/*.png / *.svg', '항로, 배치도 PNG와 벡터 SVG, 3D PNG 및 좌우 결합 그림'],
        ['data/snapshot.json', '선택 범위와 생성 시점의 설계 원본, 로컬 배치'],
        ['data/vertiports.csv', '시설 중심 좌표, 그룹, 배치, 높이, 방향'],
        ['data/waypoints.csv / links.csv', '항로 지점 좌표, 설정 고도, 연결, 폭, 수평 길이'],
        ['data/fato_endpoints.csv', 'FATO 역할, 끝점 좌표, 이륙 및 착륙 높이'],
        ['data/facility_coordinates.csv', 'FATO, 주기장, 충전 설비의 로컬 중심과 근사 위경도'],
        ['data/network.geojson', '지도 재사용용 2차원 좌표와 원본 속성'],
        ['manifest.json / readme.txt', '파일별 SHA256, 바이트 수 및 자료 해석 안내'],
    ], [2.6, 4.6], 9)
    output = io.BytesIO()
    doc.save(output)
    return output.getvalue()
