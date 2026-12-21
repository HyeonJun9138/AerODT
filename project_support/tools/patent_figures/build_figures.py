"""Create ten standalone figures from AeroDT code, archived images and observations."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
import shutil
from plate import Plate, K, G, WHITE, LIGHT

ROOT=Path(__file__).resolve().parents[3]
UL="data/workspace/documents/20261008_ulsan_run_report/"
KP="data/workspace/exports/kp2a_front_tilt1600_20261020/"
OPS="data/workspace/logs/runs/20261007T045536Z-b3986040/"
ARCH="project_support/docs/architecture/BOUNDARIES.md"
ADR="project_support/docs/adr/"
BIND="digital_twin/model_library/packages/vehicles/air/flight_model_bindings.json"
SPEC=KP+"specifications/effective_model.json"
VIEW=KP+"validation/viewer.json"
SIM="digital_twin/runtime/src/uam_vehicle_runtime.cpp"
ALIGN="digital_twin/live_twin/domains/uam/sensor_alignment.py"
FUSE="digital_twin/live_twin/domains/uam/sensor_fusion.py"
MIX="digital_twin/simulation/src/control/simple_flight/simple_flight_mixer.cpp"
GATE=ADR+"20261008_runtime_gate_admission.md"
GATEREP=ADR+"0104_vertiport_resource_reports.md"


def read(path):
    return json.loads((ROOT/path).read_text(encoding="utf-8-sig"))


def csvrows(path):
    with (ROOT/path).open(encoding="utf-8-sig",newline="") as stream:
        return list(csv.DictReader(stream))


def sha(path):
    with Path(path).open("rb") as s: return hashlib.file_digest(s,"sha256").hexdigest()


def meta(i,slug,title,topic,note,caption,refs,sources):
    p=Plate(i,title,topic,note)
    entry=dict(number=i,slug=slug,title=title,topic=topic,caption=caption,figure_note=note,
               references=refs,sources=sources)
    return p,entry


def overview():
    p,m=meta(1,"system","관측과 모의를 분리한 디지털 트윈 구조","시스템 구성",
        "두 경로는 입력과 상태의 출처를 구분하며, 화면과 기록에는 읽기 전용 상태를 전달한다.",
        "위쪽 경로는 별도 Physical 모사기가 발행한 센서 관측으로 Live Twin 상태를 추정한다. 아래쪽 경로는 운항계획을 기체의 물리 모의에 적용한다. 표현부는 두 출처의 상태를 구분해 표시한다.",
        "100 Physical 모사기 · 200 Live Twin · 300 모의 런타임 · 400 운항계획 · 600 기록 · 700 표현부",
        [ARCH,ADR+"0061_physical_uam_sensor_twinning.md",FUSE,SIM])
    p.text(48,165,"관측 경로",23,bold=True)
    p.block(48,204,310,182,"100","Physical 모사기",["비행 및 센서 모사","기체별 측정값"])
    p.block(415,204,300,182,"210","수신과 시각 정렬",["측정 시각과 수신 시각","기체·임무 세대 식별"])
    p.block(777,204,300,182,"200","Live Twin",["관측 기반 상태 추정","품질·연속성 포함"],LIGHT)
    p.text(48,447,"시뮬레이션 경로",23,bold=True)
    p.block(48,484,310,182,"400","운항계획",["편별 기체와 항로","시설과 출발 시각"])
    p.block(415,484,300,182,"420","기체별 경로 조종사",["임무 단계 판단","위치·속도·방위 목표"])
    p.block(777,484,300,182,"300","모의 런타임",["물리 상태를 적분","상태 스냅샷 방출"],LIGHT)
    for y in (295,575):
        p.arrow([(358,y),(415,y)])
        p.arrow([(715,y),(777,y)])
        p.line([(1077,y),(1124,y)])
    p.line([(1124,295),(1124,575)])
    p.arrow([(1124,345),(1202,345)])
    p.arrow([(1124,530),(1202,530)])
    p.block(1202,277,310,126,"700","표현부",["지도·기체·운항 화면"])
    p.block(1202,462,310,126,"600","기록",["관측·궤적·운항 사건"])
    return p,m


def twinning():
    p,m=meta(2,"observation","센서 관측에서 트윈 상태를 만드는 절차","상태 추정",
        "센서 측정값과 추정 결과를 구분한다. 관측이 오래되면 짧게 외삽한 뒤 동결하고 품질을 표시한다.",
        "수신부는 기체 식별자와 연속성 정보를 유지하면서 센서 측정 시각을 정렬한다. 추정부는 직전 추정 상태와 새 관측을 비교하고, 수용한 관측 자세를 표시 시각의 외삽 자세와 구분한다.",
        "110 센서 표본 · 120 관측 패킷 · 210 시각 정렬 · 220 상태 추정 · 230 트윈 상태",
        [ADR+"0061_physical_uam_sensor_twinning.md",ADR+"0080_physical_execution_publication.md",ALIGN,FUSE])
    p.text(48,164,"표본과 패킷",22,bold=True)
    p.block(48,202,306,162,"110","센서 표본",["GNSS 위치·속도","기압고도와 AHRS 자세"])
    p.block(414,202,306,162,"120","관측 패킷",["기체 ID · 임무 세대","센서 순번 · 측정 시각"])
    p.block(780,202,306,162,"210","시각 정렬",["공통 시각으로 환산","유효한 표본 결합"],LIGHT)
    p.block(1146,202,366,162,"220","상태 추정",["직전 상태에서 예측","관측 잔차 검사·보정"],LIGHT)
    for x in (354,720,1086): p.arrow([(x,283),(x+60,283)])
    p.arrow([(1329,364),(1329,432)])
    p.block(1146,432,366,164,"230","트윈 상태",["위치·속도·자세","관측 시각·품질·연속성"])
    p.text(48,445,"관측이 끊긴 구간의 표시",26,bold=True)
    for x,t1,t2 in [(64,"관측 수용","새 위치로 보정"),(418,"제한된 외삽","마지막 속도 사용"),(772,"동결","오래된 상태로 표시")]:
        p.ellipse(x+15,543,11,11,fill=WHITE,width=3)
        p.text(x,588,t1,26,bold=True)
        p.text(x,632,t2,22)
    p.arrow([(91,543),(417,543)])
    p.arrow([(445,543),(771,543)],dashed=True)
    p.text(48,700,"시간 흐름 예시이며 각 구간의 길이는 비례하지 않는다.",20,color=G)
    return p,m


def rotor_scheme(p,cx,cy,front_only):
    # Plan view: front (+x) at top, body right (+y) at right; schematic, not an exterior drawing.
    p.poly([(cx,cy-108),(cx+25,cy-61),(cx+29,cy+56),(cx+14,cy+103),(cx-14,cy+103),
            (cx-29,cy+56),(cx-25,cy-61)],fill=LIGHT,width=3)
    for sy in (-1,1):
        y=cy+61*sy
        for sx in (-1,1):
            x=cx+104*sx
            p.line([(cx+23*sx,cy+33*sy),(x,y)],width=5)
            p.ellipse(x,y,34,34,width=3)
            if not front_only or sy==-1:
                p.line([(x-21,y+9),(x+21,y-9)],width=4)
                p.line([(x-19,y+15),(x+23,y-3)],width=1.6)
            else:
                p.ellipse(x,y,5,5,fill=K)
            p.text(x+(41 if sx>0 else -41),y,("F" if sy==-1 else "R")+("R" if sx>0 else "L"),
                   20,bold=True,align="left" if sx>0 else "right")
    p.arrow([(cx,cy-119),(cx,cy-151)],width=2)
    p.text(cx+16,cy-143,"전방 +x",18)


def airframe():
    p,m=meta(3,"airframes","기체별 동역학과 제어기의 선택","기체 모델",
        "사선은 틸트 구동기가 연결된 로터, 가운데 점은 기체 기준 수직 방향을 유지하는 로터를 뜻한다.",
        "계획은 외형 식별자에 대응하는 모델 패키지 버전과 제어기 식별자를 고정한다. 전방 틸트형은 로터 ID와 장착 위치로 앞뒤를 구분하며, 뒤 로터도 추력을 낸다.",
        "310 기체 모델 패키지 · 320 SimpleFlight 제어·배분 · 330 구동기",
        [BIND,"digital_twin/model_library/vehicle_flight_models.py",SPEC,
         "digital_twin/model_library/packages/vehicles/air/tiltrotor_uam/conventional1600/0.1.0/manifest.json",MIX])
    p.text(48,164,"310   등록된 기체 패키지",24,bold=True)
    p.text(610,164,"320   해당 골격의 제어·배분",24,bold=True)
    p.text(1160,164,"330   로터와 틸트",24,bold=True)
    p.arrow([(393,164),(572,164)])
    p.arrow([(1018,164),(1122,164)])
    for x,tit,sub,desc in [(48,"쿼드 틸트","AirTaxi 계열의 운용 모델","네 로터 모두 틸트"),
                           (805,"전방 틸트","KP2A 운용 모델","앞 두 로터만 틸트")]:
        p.rect(x,215,707,494,fill=WHITE)
        p.text(x+26,253,tit,31,bold=True)
        p.text(x+26,294,sub,24)
        p.text(x+680,255,"1,600 kg",24,align="right")
        rotor_scheme(p,x+350,493,x>50)
        p.text(x+350,662,desc,27,bold=True,align="center")
    return p,m


def tick():
    p,m=meta(4,"physics_tick","한 계산 주기의 폐루프 비행 제어","물리 실행",
        "새 힘과 모멘트는 다음 주기에 사용한다. 목표값은 제어기에 입력되며 기체의 위치나 자세를 덮어쓰지 않는다.",
        "시계가 진행하면 강체 적분기는 직전 주기의 힘과 모멘트를 사용한다. 환경·센서 갱신에 이어 제어기와 구동기를 갱신하고, 다음 주기의 합력·합모멘트와 읽기 전용 상태 스냅샷을 생성한다.",
        "320 제어·배분 · 330 구동기 · 340 강체 적분 · 350 상태 스냅샷",
        [ARCH,SIM,MIX,"digital_twin/simulation/src/actuation/rotor_actuator.cpp",
         "digital_twin/contracts/include/aerodt/digital_twin/contracts/state_snapshot.hpp"])
    p.text(48,168,"주기 k",24,bold=True)
    p.block(48,206,406,153,None,"① 시계 진행과 강체 적분",["340   직전 합력·합모멘트 사용","속도·위치·자세 갱신"],LIGHT)
    p.block(568,206,406,153,None,"② 환경과 센서 갱신",["새 기체 상태의 환경 반영","표본 시각에 맞춰 센서 갱신"])
    p.block(1088,206,424,153,None,"③ 제어와 명령 배분",["320   조종 목표와 상태 사용","골격별 구동기 명령 산출"])
    p.arrow([(454,283),(568,283)]);p.arrow([(974,283),(1088,283)])
    p.arrow([(1300,359),(1300,443)])
    p.block(1088,443,424,153,None,"④ 구동기 갱신",["330   로터 추력·실제 틸트각","조종면 변위 반영"])
    p.block(568,443,406,153,None,"⑤ 힘과 모멘트 합성",["로터와 공력의 기여를 합산","다음 주기의 입력으로 보관"])
    p.block(48,443,406,153,None,"⑥ 상태 스냅샷 방출",["350   같은 주기의 상태 공개","기록·표시가 읽기 전용으로 사용"],LIGHT)
    p.arrow([(1088,520),(974,520)]);p.arrow([(568,520),(454,520)])
    p.arrow([(772,596),(772,681),(23,681),(23,283),(48,283)],width=2,dashed=True)
    p.text(322,653,"다음 주기 k + 1의 강체 적분 입력",22,bold=True,align="center")
    return p,m


def fleet():
    p,m=meta(5,"fleet","다중 비행계획의 적용과 기체별 실행","다기체 운항",
        "각 편의 경유점 순서와 운용 속도를 조종 목표로 사용하며, 서로 다른 기체의 물리 상태를 별도로 계산한다.",
        "운항계획에는 편·기체·출도착 시설과 항로가 연결된다. 같은 시나리오 안에서 기체마다 조종사와 런타임을 연결하고, 관측 결과를 기체 식별자와 시각으로 구분해 표시·기록한다.",
        "410 운항계획 · 420 기체별 경로 조종사 · 300 모의 런타임 · 350 상태 스냅샷",
        [ARCH,"user_application/uam_mission/flight_planning.py","user_application/uam_mission/scenario_pilots.py",
         "digital_twin/simulation/scenario_engine.py",BIND])
    p.block(48,290,307,210,"410","운항계획",["편·기체·시설 배정","경유점과 운용 속도","기체의 모델 참조"],LIGHT)
    p.line([(355,394),(399,394),(399,254)]);p.line([(399,394),(399,548)])
    for y,l,air in [(181,"기체 A","예: 쿼드 틸트"),(475,"기체 B","예: KP2A 전방 틸트")]:
        p.arrow([(399,y+73),(447,y+73)])
        p.block(447,y,331,162,"420",l+" 조종사",[air,"경유점·단계로 목표 계산"])
        p.arrow([(778,y+73),(839,y+73)])
        p.block(839,y,305,162,"300",l+" 런타임",["제어기와 구동기","기체별 물리 상태"],LIGHT)
        p.arrow([(1144,y+73),(1201,y+73)])
        p.block(1201,y,311,162,"350",l+" 스냅샷",["기체 ID · 시각","자세와 실제 구동기 값"])
    p.text(448,410,"각 기체가 자신의 패키지와 제어기를 사용",24,bold=True)
    return p,m


def facilities():
    p,m=meta(6,"resources","시설 점유 보고에 따른 연계 출발 판단","버티포트 운용",
        "계획상 빈자리는 실제 빈자리를 뜻하지 않는다. GATE와 FATO는 기체의 실제 이탈 관측으로 해제한다.",
        "버티포트 운영자는 점유자와 예약자를 구분해 보고한다. 목적지가 만석이면 PSU는 연결 가능한 출발들을 함께 검토한다. 모두 준비된 경우에만 묶음을 출발 처리하며, 준비가 안 되면 새로 잡은 미사용 의도를 반환한다.",
        "510 버티포트 운영자 · 520 자원 보고 · 530 PSU 순서·허가 판단",
        [GATEREP,GATE,"user_application/uam_mission/vertiport_operator.py","project_support/tests/validation/test_gate_admission_native.py"])
    p.block(48,182,350,150,"510","버티포트 운영자",["자기 시설의 점유 관측","GATE · FATO · 충전시설"])
    p.block(478,182,448,150,"520","자원 보고",["점유자와 예약자를 구분","보고 순번·유효 시각·자원 개정"])
    p.block(1006,182,506,150,"530","PSU 판단",["유효한 보고와 목적지 수용량 검사","개별 출발 또는 연결할 묶음 선택"],LIGHT)
    p.arrow([(398,258),(478,258)]);p.arrow([(926,258),(1006,258)])
    p.text(48,397,"두 시설이 만석인 경우의 폐쇄 교환 예",26,bold=True)
    p.rect(48,449,240,131);p.text(168,489,"시설 A",29,bold=True,align="center")
    p.text(168,541,"GATE 점유 중",23,align="center")
    p.rect(655,449,241,131);p.text(775,489,"시설 B",29,bold=True,align="center")
    p.text(775,541,"GATE 점유 중",23,align="center")
    p.arrow([(288,487),(655,487)],width=3)
    p.arrow([(655,549),(288,549)],width=3)
    p.text(472,462,"A에서 B로 출발",22,align="center")
    p.text(472,581,"B에서 A로 출발",22,align="center")
    p.text(48,661,"화살표는 검토하는 출발 방향을 나타낸다.",21,color=G)
    p.block(975,407,537,108,None,"전체 준비",["필요한 경로·슬롯 확인 후 함께 출발"],LIGHT)
    p.block(975,553,537,108,None,"일부 미준비",["미사용 예약 반환 · 출발 대기"])
    return p,m


def route():
    fc=UL+"tables/flights.csv";nt=UL+"tables/ulsan_route_nodes.csv";tr=UL+"tables/observed_track_sample_20s.csv"
    id_="FPL000001"
    flight=next(a for a in csvrows(fc) if a["flight_id"]==id_)
    nodes={a["id"]:a for a in csvrows(nt)}
    planned=[(float(nodes[i]["longitude"]),float(nodes[i]["latitude"])) for i in json.loads(flight["route_nodes"])]
    with (ROOT/tr).open(encoding="utf-8-sig",newline="") as stream:
        selection=[row for row in csv.DictReader(stream) if row["flight_id"]==id_]
    observed=[(float(a["longitude"]),float(a["latitude"])) for a in selection]
    heights=[float(a["altitude_m"]) for a in selection]
    ts=[float(a["time_s"]) for a in selection];minutes=[(t-ts[0])/60 for t in ts]
    p,m=meta(7,"observed_route","계획 항로와 관측 궤적의 비교","운항 기록",
        f"울산 시나리오 · {flight['aircraft_id']} / {id_} · 약 20초 간격의 위치 표본 {len(selection)}개를 표시했다.",
        "중구 우정혁신도시에서 태화강역까지의 계획 경유점과 같은 편의 모의 운항 위치를 겹쳐 그렸다. 오른쪽 고도선은 같은 표본에서 구했으며, 표본 사이의 연속 비행이나 항로 오차 허용 여부를 판정한 것은 아니다.",
        "410 항로 계획 · 600 시각별 운항 기록",
        [nt,fc,tr,UL+"summary.json"])
    p.text(48,162,"평면 위치",25,bold=True)
    p.rect(48,200,848,505)
    low_lon=min(x for x,y in planned+observed);low_lat=min(y for x,y in planned+observed)
    mean_lat=sum(y for _,y in planned)/len(planned)
    def km(pt):return ((pt[0]-low_lon)*111.32*math.cos(math.radians(mean_lat)),
                       (pt[1]-low_lat)*111.32)
    xys=list(map(km,planned+observed));dx=max(x for x,y in xys);dy=max(y for x,y in xys)
    sc=min(695/dx,348/dy)
    def proj(pt):
        x,y=km(pt);return (470+(x-dx/2)*sc,451-(y-dy/2)*sc)
    pp=list(map(proj,planned));oo=list(map(proj,observed))
    p.line(pp,color="#676767",width=3.5,dashed=True)
    p.line(oo,color=K,width=2.3)
    for x,y in pp: p.rect(x-6,y-6,12,12,fill=WHITE,stroke=G,width=2)
    for x,y in oo:p.ellipse(x,y,2.6,2.6,fill=K,width=1)
    x,y=pp[0];p.text(x,y-26,"출발 F1",22,bold=True,align="center")
    x,y=pp[-1];p.line([(x-7,y+2),(x-36,y+18),(x-50,y+18)],width=1.8)
    p.text(x-57,y+18,"도착 F2",22,bold=True,align="right")
    p.arrow([(82,319),(82,257)],width=2);p.text(82,232,"N",20,bold=True,align="center")
    p.line([(90,668),(90+sc,668)],width=3)
    p.line([(90,661),(90,674)],width=2);p.line([(90+sc,661),(90+sc,674)],width=2)
    p.text(90+sc/2,640,"1 km",19,align="center")
    p.line([(486,668),(533,668)],color=G,width=3,dashed=True);p.text(547,668,"계획",20)
    p.line([(645,668),(692,668)],width=2.4);p.ellipse(668,668,3,3,fill=K)
    p.text(706,668,"관측 위치",20)
    p.text(958,162,"기록 고도",25,bold=True)
    p.text(958,224,"중구 우정혁신도시  →  태화강역",26,bold=True)
    p.text(958,273,"출발 VP024 / F1     도착 VP021 / F2",23)
    p.text(958,342,"고도 (m)",22)
    x0,x1,y0,y1=1030,1492,391,625
    max_h=max(100,100*math.ceil(max(heights)/100))
    for hgt in (0,max_h//2,max_h):
        yy=y1-hgt/max_h*(y1-y0)
        p.line([(x0,yy),(x1,yy)],color="#bcbcbc",width=1)
        p.text(x0-14,yy,hgt,18,align="right")
    p.line([(x0,y0),(x0,y1),(x1,y1)],width=2)
    xmax=math.ceil(minutes[-1]/2)*2
    for minute in (0,xmax//2,xmax):
        xx=x0+minute/xmax*(x1-x0)
        p.line([(xx,y1),(xx,y1+9)],width=2);p.text(xx,y1+28,minute,19,align="center")
    p.line([(x0+v/xmax*(x1-x0),y1-h/max_h*(y1-y0)) for v,h in zip(minutes,heights)],width=3)
    p.text((x0+x1)/2,702,"첫 표본 이후 경과 시간 (분)",21,align="center")
    m["data"]={"scenario_id":read(UL+"summary.json")["scenario_id"],"flight_id":id_,"aircraft_id":flight["aircraft_id"],
               "route_node_ids":json.loads(flight["route_nodes"]),"planned_lon_lat":planned,
               "sampled_track":selection,"method":"Local equirectangular projection at mean route latitude; relative km. No basemap or invented track."}
    return p,m


def poses():
    photos=[KP+f"validation/kp2a_{stage}.png" for stage in ("hover","middle","cruise")]
    poses=read(VIEW)["poses"]
    p,m=meta(8,"actual_tilt","실제 구동기 각도와 KP2A 화면의 연결","화면 자료",
        "세 장면 모두 뒤 로터는 기체 기준 수직 방향으로 추력을 냈다. 화살표는 각 장면의 전방 로터 추력 방향이다.",
        "동일한 관측 재생에서 세 시점의 기체 부분을 확대했다. 화면 아래에는 로터 ID로 연결한 실제 구동기 각도를 표시했다. 중간 컷의 이름은 임무 단계가 아니라 관측된 각도를 뜻한다.",
        "330 구동기 · 700 표현부 · FL과 FR 전방 로터 · RL과 RR 후방 로터",
        [VIEW,SPEC,KP+"visual/kp2a/portable_asset.json",KP+"visual/kp2a/attribution.txt",*photos])
    values=[]
    for i,(name,shot,pose) in enumerate(zip(["수직 자세","중간 각도","전방 자세"],photos,poses)):
        x=48+i*501
        state=pose["state"]["actual"]
        rot=state["rotors"]
        angles={k:math.degrees(v["tilt_actual_rad"]) for k,v in rot.items()}
        af=angles["Prop_FL_actuator"]
        if abs(af-angles["Prop_FR_actuator"])>.01 or any(abs(angles["Prop_"+k+"_actuator"])>.001 or rot["Prop_"+k+"_actuator"]["thrust_n"]<=0 for k in ("RL","RR")):
            raise ValueError("Pose no longer supports the stated front/rear geometry")
        p.text(x,174,f"{i+1:02d}   {name}",27,bold=True)
        p.text(x,217,f"모의 시각  {state['physics_time_s']:.1f} s",22)
        p.photo(ROOT/shot,x+1,254,458,316,crop=(195,120,1175,722))
        p.rect(x,252,460,319,fill="none",stroke="#a3a3a3",width=1.2)
        cx,cy=x+66,678
        p.line([(cx,cy-71),(cx,cy),(cx+79,cy)],color="#9a9a9a",width=1.7,dashed=True)
        a=math.radians(af);p.arrow([(cx,cy),(cx+68*math.sin(a),cy-68*math.cos(a))],width=3.3)
        p.text(x+172,627,f"전방  {af:.1f}°",30,bold=True)
        p.text(x+172,679,"후방   0.0°",24)
        values.append({"time_s":state["physics_time_s"],"actual_angles_deg":angles,
                       "rear_thrust_n":[rot["Prop_"+k+"_actuator"]["thrust_n"] for k in ("RL","RR")]})
    m["data"]={"package":"front_tiltrotor_uam/0.2.0","samples":values,
               "source_note":"Three archived Cesium 1.143.0 frames, not photographs of a physical aircraft. Identical crop (195,120,1175,722) on all three frames; full originals supplied."}
    return p,m


def port():
    f3=UL+"figures/vp022_3d.png";fp=UL+"figures/vp022_layout.png"
    refs=read(UL+"inputs/facility_figure_sources.json")
    for f in (f3,fp):
        entry=next(v for v in refs if v["file"]==Path(f).name)
        if sha(ROOT/f)!=entry["sha256"]:raise ValueError(f"Archived facility image differs: {f}")
    data=next(v for v in read(UL+"environment.json")["ports"] if v["id"]=="VP022")
    p,m=meta(9,"vertiport","버티포트의 입체 형상과 시설 식별","화면 및 배치도",
        "울산역 VP022의 설계 자료다. 배치상의 위치와 역할을 표시하며 특정 시각의 점유 상태를 나타내지 않는다.",
        "같은 버티포트를 입체 형상과 평면으로 대조했다. 운영자는 평면에 표시된 시설 식별자로 점유와 예약을 보고하고, PSU는 그 보고를 바탕으로 운항 순서를 판단한다.",
        "510 버티포트 운영자 · 520 자원 보고 · FATO 최종접근·이륙 구역 · GATE 주기장",
        [UL+"environment.json",UL+"inputs/facility_figure_sources.json",GATEREP,f3,fp])
    p.text(48,167,"입체 형상",27,bold=True);p.text(814,167,"평면 배치",27,bold=True)
    p.photo(ROOT/f3,48,202,696,397,crop=(325,290,1110,846));p.photo(ROOT/fp,814,202,698,397)
    p.line([(779,200),(779,704)],color="#bcbcbc",width=1.5)
    p.text(48,642,"울산역 버티포트",28,bold=True)
    p.text(48,686,"VP022   /   시설 형상 렌더링",23)
    p.text(814,642,f"FATO {len(data['fatos'])}곳   ·   GATE {data['gates']}곳",28,bold=True)
    p.text(814,686,"이륙 F1·F3   /   착륙 F2·F4",23)
    m["data"]={"port_id":data["id"],"gates":data["gates"],"fatos":data["fatos"],
               "source_note":"Only white margin cropped on 3D view: (325,290,1110,846). The plan view is uncropped. Both originals supplied."}
    return p,m


def screen():
    case="data/workspace/logs/runs/20261007T125710Z-33bd9c16/"
    p,m=meta(10,"operation_view","여러 기체의 운항 상태를 표시하는 화면","실제 화면 캡처",
        "AeroDT 웹 대시보드의 보존 화면이다. 지도, 항로, 기체 표식과 상단의 비행계획 재생 패널을 함께 표시한다.",
        "80대·1,141편을 편성한 별도 시뮬레이션 실행의 화면이다. 기체 표식과 운항 집계를 같은 화면에서 읽을 수 있다. 이 캡처는 하루 전체 편의 운항 완료를 뜻하지 않는다.",
        "410 운항계획 · 350 기체별 상태 · 700 표현부",
        [case+"web.png",case+"dom.txt",case+"manifest.json",case+"summary.json"])
    p.photo(ROOT/(case+"web.png"),48,156,1004,564)
    p.rect(48,156,1004,564,fill="none",stroke="#858585",width=1)
    p.text(1094,185,"운항 재생",29,bold=True)
    p.text(1094,241,"편성 기체",22,color=G);p.text(1094,282,"80대",35,bold=True)
    p.text(1094,350,"계획된 비행",22,color=G);p.text(1094,392,"1,141편",35,bold=True)
    p.line([(1094,445),(1508,445)],width=1,color="#888888")
    p.text(1094,494,"상단 패널",24,bold=True);p.text(1094,535,"운항·공중·주기·대기 집계",22)
    p.text(1094,601,"지도",24,bold=True);p.text(1094,645,"시설과 개별 기체의 위치",22)
    m["data"]={"run_id":"20261007T125710Z-33bd9c16","source":"Archived AeroDT dashboard screenshot, full image without cropping or overlay on pixels."}
    if "1141편" not in (ROOT/(case+"dom.txt")).read_text(encoding="utf-8-sig") or "80대" not in (ROOT/(case+"dom.txt")).read_text(encoding="utf-8-sig"):
        raise ValueError("Fleet size or plan count missing from source evidence")
    return p,m


def build(destination):
    dst=Path(destination)
    figs=dst/"figures"; originals=dst/"original_screens"
    figs.mkdir(parents=True,exist_ok=True); originals.mkdir(parents=True,exist_ok=True)
    archive=[]
    for make in (overview,twinning,airframe,tick,fleet,facilities,route,poses,port,screen):
        p,m=make()
        stem=f"fig_{m['number']:02d}_{m['slug']}"
        base=figs/stem;p.save(base)
        m["png"]=base.with_suffix(".png").relative_to(dst).as_posix()
        m["svg"]=base.with_suffix(".svg").relative_to(dst).as_posix()
        m["original_images"]=[]
        for path in p.images:
            target=originals/f"{m['number']:02d}_{path.name}"
            shutil.copyfile(path,target)
            if sha(path)!=sha(target):raise ValueError(str(path))
            m["original_images"].append(target.relative_to(dst).as_posix())
        m["sources"]=[{"path":f,"sha256":sha(ROOT/f)} for f in m["sources"]]
        m["kind"]="구현 설명도" if m["number"]<=6 else "모의 운항 기록 도면" if m["number"]==7 else "보존 화면 및 배치 자료"
        archive.append(m)
    (dst/"sources.json").write_text(json.dumps(archive,indent=2,ensure_ascii=False),encoding="utf-8")
    shutil.copyfile(ROOT/(KP+"visual/kp2a/attribution.txt"),originals/"kp2a_attribution.txt")
    return archive


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination",type=Path)
    build(parser.parse_args().destination)
