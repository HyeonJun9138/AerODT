"""Assemble the illustrated Korean attachment and its figure/source index."""
from __future__ import annotations

import argparse
from io import BytesIO
import json
from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm,Pt,RGBColor
from plate import font


SHORT=[
 "AeroDT 코드 경계 · Physical UAM 센서 트위닝 설계 · 런타임 및 상태 추정 구현",
 "Physical 관측 프로토콜 · UAM 센서 시각 정렬 및 상태 추정 구현",
 "운항 기체 모델 등록표 · 1,600 kg 두 패키지의 모델 정의 및 제어기 식별자",
 "기체 런타임 · SimpleFlightMixer · 로터 힘 계산 · StateSnapshot 계약",
 "운항계획과 ScenarioPilots 구현 · 기체 모델 등록표",
 "버티포트 자원 보고 설계 0104 · 연계 출발 판단 설계 및 해당 native 시험",
 "울산 시나리오 9d3eee8b8683bfc1-358709 · FPL000001 · 계획 경유점과 약 20초 간격 위치 기록",
 "KP2A 전방 틸트 0.2.0 · Cesium 1.143.0 관측 재생 · 2026년 10월 20일 검증 자료",
 "울산 운항 보고서에 보존된 VP022 시설 배치와 3D 설계 화면 · 2026년 10월",
 "AeroDT 운항 대시보드 캡처 · 실행 20261007T125710Z-33bd9c16 · 2026년 10월 7일",
]


def style_run(run,size=11,bold=False,gray=False):
    run.font.name="맑은 고딕"
    run.font.size=Pt(size); run.bold=bold
    run.font.color.rgb=RGBColor.from_string("464646" if gray else "181818")
    fs=run._element.get_or_add_rPr().rFonts
    for k in ("ascii","hAnsi","eastAsia","cs"):fs.set(qn("w:"+k),"맑은 고딕")
    return run


def para(doc,before=0,after=0):
    p=doc.add_paragraph()
    g=p.paragraph_format;g.space_before=Pt(before);g.space_after=Pt(after)
    g.line_spacing=1.20;g.widow_control=False
    return p


def book(dst,items):
    doc=Document()
    props=doc.core_properties
    props.title="AeroDT 디지털 트윈 도면과 운항 화면"
    props.subject="라. 출원 대상 도면·사진 등 관련 자료"
    props.author="AeroDT";props.last_modified_by="AeroDT";props.comments=""
    sec=doc.sections[0];sec.orientation=WD_ORIENT.LANDSCAPE
    sec.page_width=Cm(29.7);sec.page_height=Cm(21)
    sec.left_margin=Cm(1.6);sec.right_margin=Cm(1.6)
    sec.top_margin=Cm(1.25);sec.bottom_margin=Cm(1.15)
    width=sec.page_width-sec.left_margin-sec.right_margin
    default=doc.styles["Normal"];default.font.name="맑은 고딕";default.font.size=Pt(11)
    for sty in ("Title","Heading 1"):
        s=doc.styles[sty];s.font.name="맑은 고딕";s.font.color.rgb=RGBColor.from_string("181818")
        s.font.size=Pt(20);s.font.bold=True
        borders=s._element.xpath("./w:pPr/w:pBdr")
        for b in borders:b.getparent().remove(b)
    settings=doc.settings.element
    settings.append(OxmlElement("w:doNotAutoCompressPictures"))
    for i,item in enumerate(items):
        tab=para(doc,after=4)
        tab.paragraph_format.page_break_before=bool(i)
        tab.paragraph_format.tab_stops.add_tab_stop(width,WD_TAB_ALIGNMENT.RIGHT)
        style_run(tab.add_run("라. 출원 대상 도면·사진 등 관련 자료"),9,True,True)
        style_run(tab.add_run(f"\tAeroDT  /  {item['number']:02d}"),9,True,True)
        title=doc.add_paragraph(style="Title" if i==0 else "Heading 1")
        title.paragraph_format.space_before=Pt(0);title.paragraph_format.space_after=Pt(4)
        title.paragraph_format.line_spacing=1.10
        style_run(title.add_run(f"도 {i+1}   {item['title']}"),20,True)
        # PNG is a fallback legible in Word versions without SVG support.
        # Individual full SVG plates remain editable outside the attachment.
        with Image.open(dst/item["png"]) as img:
            inner=img.crop((0,140*2,img.width,737*2))
            thumbnail=BytesIO();inner.save(thumbnail,format="PNG",dpi=(300,300));thumbnail.seek(0)
        pic=para(doc,after=4);pic.alignment=WD_ALIGN_PARAGRAPH.CENTER
        shape=pic.add_run().add_picture(thumbnail,width=width)
        shape._inline.docPr.set("descr",item["figure_note"])
        shape._inline.docPr.set("title",item["title"])
        t=para(doc,after=3);style_run(t.add_run(item["figure_note"]),11.5,True)
        t=para(doc,after=5);style_run(t.add_run(item["caption"]),11)
        for label,body in [("도면부호",item["references"]),("자료 근거",SHORT[i])]:
            t=para(doc,after=1)
            style_run(t.add_run(label+"    "),9.3,True,True);style_run(t.add_run(body),9.3,gray=True)
    doc.save(dst/"aerodt_patent_figures_ko.docx")


def helpers(dst,items):
    rows=["AeroDT 디지털 트윈 도면과 운항 화면",
          "라. 출원 대상 도면·사진 등 관련 자료 | 2026년 11월 5일","",
          "PDF와 Word: 같은 순서로 한 페이지에 한 컷씩 담았습니다. Word의 제목·설명·부호·근거는 편집 가능합니다.",
          "figures/: 10컷의 PNG(3120 × 1640, 300 dpi)와 편집 가능한 SVG. 화면 부분은 캡처 이미지입니다.",
          "original_screens/: 그림에 쓰인 보존 이미지 6장을 원래 해상도와 바이트 그대로 제공했습니다.",
          "sources.json: 그림별 저장소 상대 경로, SHA-256, 기록 ID 및 측정값. 도 7에는 선택된 경유점과 위치 표본을 포함합니다.",
          "checksums.sha256: 문서·그림·출처·원본의 SHA-256입니다.","",
          "그림 목록"]
    rows += [f"도 {x['number']:>2}  {x['title']} | {x['kind']}\n       {SHORT[x['number']-1]}" for x in items]
    rows += ["","도면부호","100 Physical 모사기 / 110 센서 표본 / 120 관측 패킷",
             "200 Live Twin / 210 수신·시각 정렬 / 220 상태 추정 / 230 트윈 상태",
             "300 모의 런타임 / 310 기체 모델 패키지 / 320 제어·배분 / 330 구동기 / 340 강체 적분 / 350 상태 스냅샷",
             "400 운항계획 계통 / 410 편별 운항계획 / 420 기체별 경로 조종사",
             "510 버티포트 운영자 / 520 자원 보고 / 530 PSU 운항 순서·허가 판단",
             "600 기록 / 700 표현부","","자료의 성격",
             "도 1~6은 AeroDT 구현과 설계 문서를 바탕으로 새로 그린 설명도입니다. 도 3의 평면 기호는 실제 외피 윤곽이나 치수를 나타내지 않습니다.",
             "도 7은 울산 실행의 저장된 계획 경유점과 모의 위치 표본을 사용했습니다. 계측 실비행 결과가 아닙니다.",
             "도 8은 연구 기체의 Cesium 관측 재생입니다. 같은 실행의 비행 적합성 전체를 뜻하지 않습니다. 기존 수동 역천이 고도 시험은 5 m 기준에 미달했습니다.",
             "도 9의 시설 배치는 실시간 점유 자료가 아닙니다. 도 10은 도 7과 다른 시뮬레이션 실행의 원본 운항 화면입니다.",
             "도 8의 세 장면은 같은 영역으로 확대했고 도 9의 입체 형상은 흰 여백을 정리했습니다. 도 10은 전체 화면을 비율 그대로 배치했습니다.",
             "기체 외형과 지도 화면: KP2A 출처 표시는 original_screens/kp2a_attribution.txt에 보존했습니다. 위성지도·지도 제공자 표시는 도 10의 원본 화면에 남겼습니다.",
             "발명 설명 대상은 도면에서 기술하는 시스템 동작입니다. 실물 비행 사진, 제조사 제원 인증, 또는 모든 계획편의 완료 실적을 나타내지 않습니다."]
    (dst/"readme_ko.txt").write_text("\n".join(rows)+"\n",encoding="utf-8-sig")
    # A browsing aid; the ten plates retain their full size in figures/.
    w,h=1260,1140
    sheet=Image.new("RGB",(w,h),"#f2f3f4");dr=ImageDraw.Draw(sheet)
    dr.text((35,22),"AeroDT   디지털 트윈 도면과 운항 화면",font=font(16,True),fill="#191919")
    dr.text((35,71),"구현 설명도 6컷     |     운항 기록 1컷     |     화면·배치 자료 3컷",
            font=font(9,False),fill="#454545")
    for i,it in enumerate(items):
        x=29+(i%3)*402;y=126+(i//3)*247
        with Image.open(dst/it["png"]) as img:
            img.thumbnail((388,204),Image.Resampling.LANCZOS);sheet.paste(img,(x,y))
        dr.text((x+2,y+210),f"{i+1:02d}  {it['topic']}",font=font(8,True),fill="#262626")
    sheet.save(dst/"figure_index.jpg",quality=94)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination",type=Path)
    dst=parser.parse_args().destination
    data=json.loads((dst/"sources.json").read_text(encoding="utf-8"))
    book(dst,data);helpers(dst,data)
