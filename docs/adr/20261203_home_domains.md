# 홈의 제품군: AAM, Drone, Satellite, MUMT와 도메인마다의 Library

- 날짜: 2026-12-03
- 상태: 결정, 구현함(2026-12-03)
- 범위: `user_application/web`의 홈(도메인 고리, 솔루션 목록), 사이드바, 작업실 틀, 3D 모델 Library, `user_application/solutions`의 솔루션 명세
- 앞선 결정: `20261129_gui_coherence.md`(한 길: Domain → Solution → 모드 → 작업)

## 배경

사용자 요청(2026-12-03): 드론에도 있고 UAM에도 있는 것들을 묶어 더 직관적인 제품군으로. 첫 화면은 Domain 선택,
Domain마다 그 안에 Library. 첫 화면은 AAM(UAM을 AAM으로), UAV, FlightSim, Satellite로 묶고 Library에는 그 도메인에
해당하는 모델만 모은다.

정한 것(같은 날 사용자 답):

- FlightSim에는 DroneSim(Multi-Rotor Sim, Conventional Sim)만 넣는다. VDT 비행 모델은 AAM의 VehicleTwin에 그대로 둔다.
- MUMT는 MUMT로 따로 두고, 이번 정리에 함께 넣는다(카드, Library, 카드 문구).
- 이어서 FlightSim과 UAV를 하나로 합치고 이름은 Drone. 카드는 기체 모양이 아니라 운용 분야로 나눈다는 기준을 받아
  이름은 Drone 그대로, 카드 부제는 "소형 무인기 비행 시험"으로 정했다.

## 결정

홈 고리의 카드 네 장, 이 순서: **AAM, Drone, Satellite, MUMT.** Library 카드는 고리에서 빠지고
각 카드 안의 마지막 솔루션이 된다.

| 카드 | 카드 id | 솔루션 |
|---|---|---|
| AAM | `uam` | OpsSim, VehicleTwin, OperationalTwin, AILabs, Library |
| Drone | `drone` | DroneSim, AI Labs(드론 리얼리티 뷰), Library |
| Satellite | `satellite` | 위성 관측, OrbitSim, SatelliteTwin, Library |
| MUMT | `mumt` | MissionSim, FighterSim, Library |

### 나누는 기준은 운용 분야

카드는 기체의 모양이 아니라 누가, 어디서, 무엇을 위해 날리느냐로 나눈다. 같은 모양의 기체가 두 카드에 나올 수 있다.

| 카드 | 하는 일 |
|---|---|
| AAM | 유인 여객 기체의 설계, 비행 시험, 운항 |
| Drone | 소형 무인기의 비행 시험과 탑재 센서 시험 |
| Satellite | 궤도 설계와 위성 운용 |
| MUMT | 유무인 협업 군 임무 |

- KP-2 Mini는 UAM 모양이지만 광나루에서 드론 규정으로 날리는 축소 무인 시험기라 Drone(DroneSim)에 있다.
  실물 크기 KP-2A, KP-2C는 AAM의 VehicleTwin에 있다.
- DroneSim의 쿼드, 헥사, 푸셔 VTOL, 고익 연습기, 모터 글라이더는 모양이 달라도 모두 소형 무인기를 날려 보는 일이다.
- 군용 무인기(Global Hawk 등)는 군 임무에 쓰이므로 MUMT의 Library에 있다.

### 실행되는 곳과 보이는 곳을 나눈다

솔루션의 `domain`은 실행되는 곳이다: 주소(`#/drone/flight_sim`), 지도와 서버 경로, 활성 도메인, 서버의 실시간
범위. 이번에 새로 둔 `home_domain`은 홈의 어느 카드 아래에 보이는가다. 없으면 `domain`과 같다. 지금 둘이 다른 것은
Library 네 개다(실행은 `library`, 보이는 곳은 각 카드).

- 내부 id는 바꾸지 않는다. AAM 카드의 id는 `uam`, Drone 카드의 id는 `drone`이다. 주소, 서버 경로, Python 쪽,
  진행 중인 드론과 VDT 작업 파일은 그대로다. 화면의 이름만 AAM, Drone이다(`DOMAIN_CARDS`, `DOMAINS[].label`, 사이드바).
- 홈 목록, 고리 카드의 열림 여부, 사이드바 행, 도메인 준비 화면이 미리 받는 화면은 모두 `home_domain`으로 고른다
  (`shell/home_domain.js`). 솔루션을 주소로 찾을 때는 `domain`과 id로 찾는다.
- 작업실 틀이 붙잡아 두는 작업실의 도메인도 `home_domain`이다. 카드를 옮겨 갈 때 다른 카드의 작업실을 놓는다.

### Library는 도메인마다 하나

- 명세는 `solutions/library/<카드 id>/solution.json` 네 개. 모두 `domain: "library"`, `entry: "studio"`, `order: 90`
  (카드 안에서 마지막). 예전 `library/models`(3D 모델)와 `library/open_data`(공개 데이터, 준비 중)는 지웠다.
- 항목의 `groups`가 보여 줄 모델 묶음(`gallery_index.json`의 `groups`)이다. 모든 묶음은 어느 한 Library에 속한다(시험).

| Library | 묶음 |
|---|---|
| AAM | `uam`(AAM 기체), `aircraft`(항공기), `people`(사람), `facility`(시설과 소품) |
| Drone | `drone`(DroneSim이 날리는 기체를 포함한 드론 9종) |
| Satellite | `satellite` |
| MUMT | `military` |

- 3D 모델 화면은 하나(`model_gallery`)이고 여러 Library가 연다. 작업실 틀은 화면을 연 솔루션을 기억하고, 다른
  솔루션이 같은 화면을 열면 놓고 다시 만든다. 화면 공장은 항목을 받는다(`pages[opens](host, item)`).
- 묶음이 하나인 Library는 묶음 고르기를 숨긴다.

### 카드 그림과 글

- 카드 한 줄: AAM 미래 항공 모빌리티, Drone 소형 무인기 비행 시험, Satellite 궤도와 관측, MUMT 유무인 복합 운용.
- Drone 그림은 예전 드론 카드의 중형 촬영 드론 그대로다(`shell/branding/domains/drone.webp`).
- MUMT 솔루션 카드의 서술문("~수행합니다")과 가운뎃점을 다른 도메인처럼 명사형으로 고쳤다.
- 솔루션 다섯 장(AAM)은 한 줄에 놓는다(`shell.css`의 `data-count="5"`).

### 같은 날 거둔 것

처음 구현은 다섯 장(AAM, UAV, FlightSim, Satellite, MUMT)이었다. FlightSim은 실행 도메인 없이
`home_domain: "flightsim"`으로 DroneSim만 보이는 카드였고, 고익 연습기 그림과 자기 Library가 있었다. 사용자 요청으로
UAV와 합쳐 Drone이 되면서 FlightSim 카드, `library/flightsim`, `flightsim.webp`를 지웠다. DroneSim은 다시 기본값대로
`drone` 카드에 보인다.

## 바꾸지 않은 것

- 작업실 안의 UAM이라는 말(서울 UAM 운항, `UAM` 표시 칩, 모델 이름의 UAM)은 그대로다. 도메인 이름만 바꿨다.
- MUMT 작업실은 계속 자기 틀이다(사이드바 없음). MUMT 화면 파일은 고치지 않았다.
- 서버가 이 명세를 읽는 코드(`registry.py`)는 `home_domain`과 `order`를 더 내보낸다. 이전 서버 프로세스는 둘 다 모르므로
  다시 시작하기 전에는 Library 네 개가 어느 카드에도 나오지 않는다.
