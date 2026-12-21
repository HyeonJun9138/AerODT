# MUMT 도메인: DSS_KU의 임무 계획과 SIM 임무 수행을 AeroDT로 (2026-11-19)

## 배경

2026-11-19에 사용자가 자신의 다른 프로젝트 DSS_KU(LAH 유무인 협업 의사결정지원, GitLab `KU_HyeonJun/lahmumt`,
v1.7.69)를 AeroDT의 MUMT 도메인으로 가져오라고 했다. 요구는 세 가지다.

1. 내부 통신을 바꾼다. nFusion 미들웨어를 쓰지 않는다.
2. 임무 계획: 실제 임무(0201 협업기저임무, 0203 비행참조정보)를 만드는 화면을 가져온다.
3. 임무 수행: SIM에서 임무가 수행되는 방식을 거의 그대로 가져오고, 화면은 AeroDT 시뮬레이션 화면으로 옮겨
   개선·최적화한다.

조사(읽기 전용)에서 확인한 것:

- **nFusion.** pythonnet으로 .NET DLL을 불러 쓰는 DDS 방식의 미들웨어다. 쓰는 API는 7개뿐이고
  `push_center.push_message`와 `receive_center.notify` 뒤에 숨어 있다. 계획기, SIM, 감시 로직은 dict와 JSON만 다룬다.
  - 0201·0203·0301~0304는 버스에 ID만 싣는다. 내용은 공유 폴더의 JSON 파일로 오간다.
  - 일곱 프로세스가 버스, 공유 파일(`Logs/Scenario_*/SBC3`), UDP 제어, `DSS_Internal` 파일로 맞물려 돈다.
- **임무 생성 화면.** `modules/info_manage/mission_creation_gui.py`다. MapLibre 웹 화면이며, 작전 Type별 안내 순서를
  따라 0203을 먼저 입력하고 이어서 0201과 적 배치를 입력한다.
- **SIM.** `modules/sim/runtime/sim_service.py`(1.3만 줄)와 기체 모델(`uav.py`, `waypoint_pid.py`, `lah_static.py` 등)이다.
  - SIM은 0201·0203을 직접 수행하지 않는다. 계획기(`mission_planning`, 37만 줄)가 만든 기체별 경로
    (MissionPlan, IndividualMissionPlan, FlightPath)를 0903이 오면 불러 수행한다.
  - 상태는 0401(유무인기 상태)과 0402(전장 상황)로 낸다.

## 결정

1. **범위.** MUMT 도메인을 더한다. 가져오는 것은 임무 계획 입력과 SIM의 임무 수행이다.
   - 계획기(MMR), 감시(MSM), 의사결정 옵션(MOB), 정보관리(INF), 대시보드 프로세스는 가져오지 않는다.
   - DSS_KU 코드를 저장소에 그대로 두지 않는다. 필요한 부분을 AeroDT 계층에 나눠 옮긴다.
2. **통신.** nFusion과 공유 폴더 조정을 쓰지 않는다.
   - 한 프로세스 안에서 타입이 정해진 값을 호출로 넘긴다. 내부 EventBus는 만들지 않는다(루트 규칙 4).
   - 브라우저와는 대시보드의 HTTP API로 주고받는다.
   - ICD의 키와 코드는 그대로 둔다(`digital_twin/contracts/mumt.py`). DSS_KU가 쓴 0201·0203·TargetInfo 파일은 여기서
     그대로 읽히고, 여기서 쓴 파일은 DSS_KU에서 읽힌다.
   - SIM이 받던 0903(계획 적용)과 0803(다음 임무)은 실행에 대한 호출이 된다. 0401·0402는 실행 스냅샷의 같은 이름
     필드가 된다(임무 수행 단계에서 구현).
3. **임무 계획 입력(`mumt_mission_input`).**
   - 규칙: `user_application/mumt_mission/mission_input.py`. DSS_KU의 상태 키와 검사, 문서 형식이 같다.
     DSS_KU 저장본 22개를 같은 지면 고도로 왕복해 0201·0203·TargetInfo가 동일함을 확인했다.
   - 저장: `data/simulation/mumt_mission_records.py`가 계획 하나를 폴더 하나에 담는다
     (`data/workspace/mumt/missions/<이름>/0201_<이름>.json` 등). DSS_KU 폴더와 서로 열린다.
     예제는 DSS_KU 시험 시나리오 다섯(Type1~5)이며 읽기 전용이다.
   - 지면 고도: 0203 점은 지면 위 기준 AGL에 둔다. DSS_KU는 SRTM을 읽었고, 여기서는 FABDEM 묶음의 해발 고도를
     읽는다(`LocalDem.sample_msl`). DSS_KU 저장본 154점에서 차이는 수 m였다. 타원체 고도를 쓰면 약 23 m 어긋난다.
   - 화면: `user_application/web/domains/mumt/planning`.
     - 단계와 안내 순서, 원형 유형·지역·구역 종류 선택, 선 폭 드래그, 되돌리기가 DSS_KU와 같다(`mission_flow.js`).
       문구는 5절에 따라 평범한 말로 바꿨다.
     - 지도는 MUMT 전용 Cesium 장면이다(`digital_twin/visualization/web/mumt_scene.js`). 위성 영상과 FABDEM 지형 위에
       계획이 땅에 붙어 그려진다.
     - 위성 영상은 ArcGIS World Imagery 한 겹이다(2026-11-20 사용자 선택).
       - 전에는 브이월드 위성을 그 위에 겹쳤다. 브이월드는 같은 단계에서도 지역마다 촬영본이 달라 경계가 직선으로 끊겼고,
         DMZ 근처 FighterSim 시나리오에서 가장 눈에 띄었다. 영상 요청도 두 배였다.
       - 브이월드는 World Imagery를 불러오지 못할 때만 대신 쓴다.
       - 공용 지도(UAM)의 영상 선택은 그대로다.
   - 공개 API(schema_version 1, `communication/web/domains/mumt/mission_routes.py`):
     - `GET /api/mumt/catalog`, `GET /api/mumt/elevation`
     - `GET·POST /api/mumt/plans`, `GET·DELETE /api/mumt/plans/{key}`, `POST /api/mumt/plans/documents`
     - 쓰기는 같은 출처에서만 받는다.
4. **임무 수행(`mumt_simulation`, `mumt_run`).**
   - 기체 모델과 유도는 DSS_KU SIM의 식과 상수를 그대로 옮긴다(`digital_twin/simulation/mumt`). 매개변수는
     model_library 묶음 `mumt_uav`, `mumt_lah`다.
   - 계획의 출처는 둘이다.
     1. DSS_KU 실행 폴더(`Logs/Scenario_*/SBC3`)에 남은 계획기 결과를 그대로 수행한다.
     2. 여기서 만든 계획은 기준 계획(stand-in)이 기체별 경로를 만든다. 계획기 자리는 계약으로 두고, 실제 계획기는
        나중에 그 자리에 앉는다.
   - 실행이 현재 상태를 혼자 소유하며 World에는 아무것도 더하지 않는다(SDC 실행과 같은 자리).
   - 기체 모델 이식은 DSS_KU와 같은 결과를 낸다. 실제 FlightPath 8개를 300~450초 돌린 위치 차이는 0.0 m였다
     (`project_support/tests/web_live/test_mumt_vehicle_models.py`). 같은 결과에서 UAV 한 스텝은 2.2배 빨라졌다.
   - 실행(`digital_twin/runtime/mumt/run.py`, `MumtRun`)의 계약:
     - `load(payload, name, targets)`가 0903을, `next_mission()`이 0803을 대신한다. 스텝은 DSS_KU와 같은 1/15초 고정이다.
     - `snapshot()`의 `agentStateList`·`targetList`는 0401·0402의 필드 이름 그대로다. 화면용으로 기체마다
       `phase`·`inputMissionID`(LAH는 공격 중 `attackTargetID`)를, 표적마다 `detected`와 DSS_KU 교전 감시의 단계
       `engagement`(hidden·found·tracked·assigned·destroyed)·`trackedBy`·`assignedTo`를 더했다. 표적은 탐지 전의 것도
       모두 싣는다(모사이므로 실제를 안다). 위쪽에 `missionComplete`·`allMissionsComplete`가 있다.
     - 표적 종류 6은 DSS_KU에서 `군인`이지만 여기서는 `경계초소`로 부르고 그린다(2026-11-20 사용자 요청: 사람이 표적으로
       나오지 않게). wire의 번호 6과 시뮬레이터 설정(고정, 사거리 600 m)은 같다. 이름은 `contracts/mumt.py`의
       `TARGET_TYPES`가 정하고 `GET /api/mumt/catalog`·화면 표가 그대로 쓴다.
     - SIM 밖 프로세스가 내리던 일을 받는 호출: `assign_attack`(MMR의 공격 계획 0903처럼 LAH 한 대의 경로에 공격점을
       넣는다), `ignore_target`(targetInfo의 무시), `repeat_mission`(0803 execute=2, 현재 임무를 처음 점부터 다시),
       `command(aircraft, hold|resume|rtb)`(0802 강제 명령). SIM의 기회 공격(`SIM_LAH_AUTO_ATTACK`)도 옮겼지만 DSS_KU
       기본값대로 꺼 둔다: 켜면 무인기가 찾기 전에 LAH가 표적을 쏴 탐지·추적·공격 흐름이 생기지 않는다.
     - DSS_KU의 SimulationService와 단계마다 비교해 차이 0(평지 1500초·FABDEM 900초·공격 지시 2500초).
     - 다음 임무로 넘어가는 판단과 탐지 뒤의 결정은 DSS_KU에서 SIM 밖(MSM·MOB·MMR, 조종사)이 했다. 아래 운용자 결정이
       그 자리를 맡는다.
   - 계획 묶음(`user_application/mumt_mission/plan_payload.py`)은 DSS_KU `build_mission_plan_payload`와 같은 키다.
     기준 계획기(`standin_planner.py`)의 규칙: 선 임무는 여섯 기가 회랑 안에 나란히, 구역 임무는 무인기 셋이 띠를 하나씩
     맡아 가운데를 날며 카메라가 띠를 지그재그로 훑고(운용 모드 2, DSS_KU 계획기의 수색 모양), 그 밖에는 카메라가 바로
     아래를 본다(모드 6, 짐벌 -90°). LAH는 구역 가장자리에 조금씩 떨어져 제자리 비행한다(`hovering.time`). 무인기는 인수
     지점에서 시작해 인계 지점에서, LAH는 복귀 지점에서 끝난다.
   - **운용자 결정**(DSS_KU 조종사 화면의 두 질문). 질문이 떠도 실행은 멈추지 않는다(2026-11-20 사용자 지적, DSS_KU와
     같음): 끝난 임무의 끝에서는 기체가 날며 기다리고 배속도 그대로다. 옵션 인가를 기다리는 동안만 배속을 실시간(1×)으로
     낮춘다(DSS_KU `SIM_REPLAN_HOLD_SPEED=1.0`). 600초 안에 답이 없으면 배속 제한만 풀린다(`SIM_REPLAN_HOLD_APPROVAL_TIMEOUT_SEC`).
     - 협업기저임무 완료(0503 → 0803): 임무 끝마다 `다음 임무 수행` 또는 `현재 임무 재수행`. 마지막에는 `모든 협업기저임무 완료`.
     - 임무 옵션 선택(0701 → 0702): 무인기가 표적을 따라가기 시작하고 5초 뒤. 옵션은 `공격 특화`(추천, 공격할 편대기와
       거리), `공격 배제`, `정찰 특화`, 그리고 `현재 임무 유지`. 생존율·소요 시간·촬영 효과의 방향을 함께 보인다(DSS_KU
       MOB도 정해진 틀이었다). 공격자는 DSS_KU 계획기처럼 지휘기(LAH 1)를 빼고, 무장이 남은 가까운 편대기를 고르되
       직전에 쏜 기체는 다른 기체가 있으면 쉰다(`user_application/mumt_mission/standin_decision.py`).
     - `자동 진행`을 켜면 묻지 않는다: 임무는 실행이 넘기고, 따라간 지 20초 된 표적은 같은 규칙으로 공격을 맡긴다.
       기본은 꺼짐(운용자가 정한다).
     - 판단은 역할의 일이라 실행(엔진) 밖에 둔다(루트 규칙 3).
   - 대시보드(`user_application/apps/web_dashboard/domains/mumt/session.py`): 실행은 한 번에 하나이고, 스텝은 작업
     스레드에서 돈다. 1·2·5·10·30배속이며, 뒤처져도 밀린 시간은 1초까지만 따라잡는다(서버를 멈추지 않는다). 지면 고도는
     1e-4도 격자 노드마다 한 번 읽어 칸마다 네 모서리를 함께 두고 쌍선형으로 잇는다. DSS_KU 실행 폴더는
     `data/workspace/mumt/runs/<이름>`에 두면 목록에 나온다.
   - 공개 API(schema_version 1, `communication/web/domains/mumt/run_routes.py`):
     - `GET /api/mumt/run`(상태, 열린 질문 `run.prompt`와 `run.mode`), `GET /api/mumt/run/plan`(경로·임무·기준점,
       불러올 때마다 `revision`이 오른다), `GET /api/mumt/run/sources`
     - `POST /api/mumt/run/{load|play|pause|speed|reset|next|mode|answer}` `{value}`. `answer`의 값은 `{id, choice}`이며
       지난 질문의 답은 거절한다. 같은 출처에서만 받는다.
   - 수행 지도(`digital_twin/visualization/web/mumt_run_layer.js`): 기체는 파일의 앞 축을 밝혀 그려 나는 쪽을 본다.
     LAH는 DSS_KU가 그리던 UH-60이다(2026-11-20 사용자 요청: "기존 모델로"). 그 모델은 출처 조건이 "모델을 단독으로
     내려받게 하거나 재판매하지 않는다"라 저장소에 넣지 않는다: 이 컴퓨터의 작업 폴더(`data/workspace/mumt/models/
     uh60_blackhawk/`, git 제외, 출처 파일 함께)에 둔 사본을 대시보드가 이 화면에만 내준다(`GET /api/mumt/run/models/lah.glb`,
     종류 이름으로만). 주 로터와 20° 기운 꼬리 로터가 DSS_KU처럼 1:3으로 돈다. 사본이 없는 컴퓨터에서는 라이브러리의 NASA
     QSMR 헬기를 그리고 주 로터는 UAM 지도의 회전 코드(`rotor_spin.js`)로 돈다. 무인기는 DSS_KU와 같은 Global Hawk다. 2026-11-20부터는 NASA 연구 도장 모델 대신 라이브러리의 RQ-4
     (`rq4_global_hawk`, 공개 치수 14.5 m·39.9 m, 회색 운용 도장, `build_mumt_uav_models.py`)로 그린다(사용자 요청:
     "3D 모델을 실제같이"). 지나온 항적, 카메라 범위, 표적 표시를 그린다. 마우스를 올리면 강조와 카드, 누르면 가까이 따라가기(다시 누르거나
     Esc로 풀기), 표적을 누르면 그리로 간다. 왼쪽 위 `시각화` 도구는 표시(경로·항적·임무 구역·인수·인계·복귀·카메라
     범위·표적·이름)와 장면(UAM 지도와 같은 표현·시간대·날씨 설정, `scene_look_settings.js`·`atmosphere_pass.js`)을 고른다.
   - **화면 전환(2026-11-20 사용자 요청, FighterSim과 같게).** 카메라 이동은 컷이 아니라 가속·감속 비행이다. 비행과 접근은
     두 화면이 함께 쓰는 `digital_twin/visualization/web/mumt_camera.js`, 목록 행 유지는 `execution/mumt_rows.js`가 맡는다.
     - 계획을 열면 계획 전체를 위에서 내려다보는 자리로 1.8초 동안 날아간다. 거리는 화면의 좁은 쪽 시야각에 맞춰 계획
       전체가 들어오게 정한다. 기체 모델을 다 읽은 뒤(최대 2.5초)와 계획 도형이 그려진 뒤(0.4초) 출발해서 끊기지 않는다.
     - 기체나 표적을 누르면 지금 보는 자리와 방향에서 미끄러지듯 다가간다(2026-11-20 사용자 지적 "멀리서 갑자기 확대된다",
       `mumt_camera.js`의 glide). 시선은 처음 75% 동안 서서히 대상 쪽으로 돌고, 거리는 비율로 고르게 줄며, 움직이는 기체에는
       점점 실려 간다. 시간은 확대 폭에 따라 1.2~2.6초다. 멈칫한 프레임은 40 ms까지만 진행해서 튀지 않는다. 따라가기는 끝에서
       Cesium 엔티티 시점에 넘기고, 표적은 1.8 km 앞에 머문다. 지도를 잡으면 그 자리에서 멈추고 거기서부터 따라간다.
       전에는 누르는 순간 시선이 기체로 홱 돌았다(한 프레임 7~16°).
     - 자동 시점: 협업기저임무가 바뀌면 그 임무의 구역·경로와 그 임무를 맡은 기체를 비스듬히 잡고(2.2초), 무인기가 표적을
       추적해 옵션 질문이 뜨면 그 표적과 무인기를 잡고(1.6초), 모든 임무를 마치면 계획 전체로 돌아간다(2.4초). 따라가는
       중이거나 8초 안에 사용자가 지도를 움직였으면 시점을 건드리지 않는다. `시각화`의 `자동 시점` 스위치로 끈다.
     - 패널이 나타날 때 들어오고, 질문 창은 떠오르며, 임무 번호가 넘어간다. 기체가 추적·공격에 들어가거나 손실되면, 그리고
       표적이 발견·추적·할당·파괴되면 그 행이 한 번 빛난다. 계획을 바꾸면 행은 모두 새로 들어온다.
     - 계획을 읽는 동안 누른 버튼은 버리지 않고 차례로 처리한다(전에는 버려졌다). 질문의 답 버튼은 한 번 누르면 잠긴다.
     - 항적은 기체가 그려진 자리로만 잇는다(전에는 상태 위치로 이어서 기체보다 앞섰다).
     - 화면 설정의 `화면 움직임`이 줄이기면 카메라는 모두 컷이다.
5. **화면은 잘 돌아가는 것만 보인다(2026-11-19 사용자 요청).** DSS_KU는 개발 단계라 로그와 내부 이름이 화면에 많았다.
   - 수행 화면에 메시지 로그 창을 두지 않는다. 지도(기체 모델, 카메라 범위, 표적), 재생 막대, 기체·표적 목록,
     운용자 질문만 둔다. 기체를 누르면 따라간다. 오류는 서버가 답하지 않을 때만 짧게 알린다. 교전과 손실은 한 줄 알림이
     잠깐 떴다 사라진다(기록 창이 아니다).
   - DSS_KU SIM 화면에서 옮기지 않은 것(개발·시험용): ICD 번호가 붙은 제목("0701 임무 선택", "[0305]" 등), 수신 시각,
     상태 토스트, INT I/O·원시 Payload·DYN FIT 탭, 상세 명령 창, 순간이동·다중 SIM·0201 재입력 버튼, 점검표 창,
     표시 시각 기록 전송. DSS_KU의 `AUTO 자동 진행`은 시험 반복용이었지만, 계획기 없이 지켜보려면 필요해 `자동 진행`으로 둔다.
   - 계획 화면에서 ICD 배열 이름(`TakeOverInfoList[]` 등), `type=3`·`w=800m` 같은 작업용 표기, ICD 요약 덤프를 뺐다.
     안내 문구는 DSS_KU의 순서와 뜻을 지키며 평범한 말로 바꿨다(예: "UAV 인수 지점 2/3"). 고도 입력은 `고도` 버튼 뒤로 옮겼다.
     다시 생기지 않게 시험이 화면 문구를 검사한다(`mumt_mission_flow.test.mjs`).
   - 문서 파일의 키와 코드(0201·0203·TargetInfo)는 바꾸지 않았다. 바뀐 것은 사람에게 보이는 글뿐이다.
6. **솔루션과 모드.** `MissionSim`(`mission_sim`)에 `임무 계획`(`mumt_planning`)과 `임무 수행`(`mumt_execution`)을 둔다.
   - 도메인 등록(`domain_catalog.js`)의 `mumt`는 공용 지도에 아직 아무 kind도 내지 않는다. 공용 자료 출처만 쓴다.

## 하지 않은 것

- DSS_KU 계획기(MMR)와 재계획(0902·0305)은 가져오지 않았다. 여기서 만든 계획은 기준 계획으로 수행하고, 0701·0702와
  0503·0803의 결정은 운용자 질문(위 4절)이 맡는다. 옵션의 효과는 정해진 틀이며 계산한 값이 아니다.
- DSS_KU 명령 창의 목표지역 추가·임무순서 변경(0201 재입력)·좌표/표적 지향(0202)·임무 재계획(0801)은 계획기가 있어야
  해서 옮기지 않았다. 강제 명령(임무 대기·임무 복귀·귀환, 0802)은 따라가는 기체의 표시줄 단추로 옮겼다.
- 자동 생성(`auto_mission_generator.py`)은 기준 레이아웃 파일(`Logs/RTV_mission/260709_*.json`)이 이 복사본에 없어 옮기지 않았다.
- RTV 시나리오 파일(외부 모의기용)은 만들지 않는다.
- UH-60 모델은 출처 조건(단독 내려받기 금지) 때문에 저장소와 모델 라이브러리·납품 묶음에 넣지 않는다. 쓰는 곳은 이
  컴퓨터의 작업 폴더 사본뿐이다(위 4절).

## 변경 (2026-11-20, 표적 모델과 LAH 공격 효과)

MissionSim 지도는 DSS_KU 표적 종류 1~6을 모델(`tank_like`, `apc_like`, `mrl_truck_like`, `howitzer_like`, `aa_gun_like`,
`infantry_squad_like`)로 세운다. 실행은 LAH가 쏘는 순간 표적을 파괴로 표시하고 탄을 날리지 않는다. 그래서 지도는 그 순간
공격한 LAH에서 계획기의 표적 종류별 무장(유도탄, 로켓, 기관포)을 날린다. 탄이 도착하면 폭발하고, 그때부터 파괴 모습(그을림,
불, 연기)을 보인다. 실행 상태는 바꾸지 않는다. 자세한 내용은 `20261120_mumt_air_teaming.md`의 같은 날 변경
"적 장비·무장 모델과 교전 효과"에 있다.

## 변경 (2026-11-21, 지상 표적 모델 고도화와 경계초소 모델)

MissionSim 표적 모델 6종을 공용 도구 `project_support/tools/visual_assets/ground_kit.py`로 다시 만들었다. 자세한 내용은
`20261120_mumt_air_teaming.md`의 같은 날 변경 "적 장비 모델을 게임 수준으로"에 있다.

- 종류 6은 이제 사람이 없는 경계초소로 그려진다. 감시탑, 모래주머니 막사, 차단봉, 무전 마스트로 이루어진다.
- 자산 id `infantry_squad_like`, 지도 대응표, 실행과 계획기의 표적 설정은 바꾸지 않았다.
