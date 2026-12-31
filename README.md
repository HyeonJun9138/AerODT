# AerODT

개발에 참여한다면 [공동 개발 규칙](CONTRIBUTING.md)에서 작업 브랜치 만들기, 공용 코드 재사용과 PR 제출 방법을 먼저 확인하세요. 팀원이 변경을 제안하고 저장소 소유자가 `main`에 병합합니다.

## 새 PC에서 준비하기

Git LFS와 Python 3.12를 설치한 뒤 저장소 최상위에서 다음 명령을 실행한다. 아래 명령은 Windows PowerShell 기준이다.

```powershell
git lfs install --local
git lfs pull
py -3.12 -m venv data/workspace/environment/web_venv
& data/workspace/environment/web_venv/Scripts/python.exe -m pip install -r platform/server/web_dashboard/requirements.txt
```

계산과 비행 모델은 C++라서 한 번 빌드해야 한다. Visual Studio 2022(Build Tools도 된다)를 "C++를 사용한 데스크톱 개발"과
함께 설치하고 다음을 실행한다. 처음에는 몇 분 걸린다.

```powershell
python tools/build_native.py
```

| 명령 | 만드는 것 | 언제 |
|---|---|---|
| `python tools/build_native.py` | 전부. 기체 비행 모델(`aerodt_uam_*`), 드론 라이브러리, 계산 | 새 PC에서 한 번, 비행 모델의 C++를 고친 뒤 |
| `python tools/build_calculation.py --all --jobs 12` | 서버가 불러오는 계산만 | 계산의 C++를 고친 뒤 시험하기 전. 서버만 켤 때는 필요 없다. `python main.py`가 소스와 다르면 스스로 빌드한다 |

비행 모델이 없으면 서버는 켜지지만 AAM 비행을 시작할 수 없다. 켤 때 알려 준다.

회원 DB와 API 키는 서버별로 따로 관리한다. 새로 설치한 서버에서 마스터가 없을 때만 서버 PC에서
`data/workspace/environment/web_venv/Scripts/python.exe main.py -m server.simulation_host.setup_master`를 실행한다.
이메일과 비밀번호는 터미널 안내에 따라 입력한다. 기존 계정을 바꾸거나 메일을 보내지 않는다.

서버를 연 뒤 로컬 주소에서 마스터로 로그인하고 **관리자 센터 → API 관리**로 이동한다.
필요한 키를 등록하고 서버를 다시 시작한다. [서비스별 설정](platform/server/web_dashboard/README.md#인증-키-관리)을 참고한다.
소개, 시연 동영상, 촬영 기록, 운항 로그, 외부 지도 캐시와 개발 환경은 배포본에서 제외한다.

서버 PC에서는 [운영 자료 분리 안내](docs/adr/20261221_operator_storage.md)에 따라
회원, 비행 기록을 `AeroDT_Data`에, 지도 캐시를 `AeroDT_Cache`에 보관한다.
코드와 배포용 모델은 프로그램 폴더에서 관리한다. 공동 작업용으로 내려받은 새 폴더에는 기존 회원 정보가 들어 있지 않다.

브라우저 회귀 시험에는 Node.js 24와 다음 개발 의존성이 필요하다. 위에서 Python 가상환경을 준비한 뒤 실행한다.

```powershell
npm.cmd install --prefix data/workspace/environment/visual_assets --ignore-scripts --save-exact three@0.180.0 '@gltf-transform/core@4.3.0' '@gltf-transform/functions@4.3.0'
node --test tests/web_live/browser/*.test.mjs
```

### 지도와 모델 자료

3D 모델과 지형 바이너리는 Git LFS로 받는다. 지도에 쓰는 두 지형은 각각 자체 출처와 이용 조건을 따른다.

- [FABDEM V1-2](https://research-information.bris.ac.uk/en/datasets/fabdem-v1-2/)는 Jeff Neal, Laurence Hawker 및
  기여자들의 자료다. 남한 27개 타일을 표시용 격자로 변환했다. 원자료와 이 변환본은
  [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)을 따른다. 상업적 사용은 별도 문의가 필요하다.
  Produced using Copernicus WorldDEM-30 © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018.
- 도시, 하천 보정 지형은 [SRTM / USGS](https://doi.org/10.5066/F7PR7TFT) 높이에
  [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) 기반 지표 보정을 적용했다.
  Tilemaker로 변환한 OpenMapTiles 형식의 국내 벡터 DB 및 OSM 파생 DB는
  [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)을 따른다.
- 지오이드 격자는 NGA/PROJ EGM96이다. 각 지형의 `package/manifest.json`에 자료 출처와 체크섬이 있다.
  지형은 시뮬레이션 표시용이며 측량, 실제 운항 안전 판단용으로 사용하지 않는다.
- 임무 생성 화면의 지도 그림(`solutions/aam/flight_simulation/ui/mission/maps`)은 위 두 지형의 높이로 그렸다. 수도권은 SRTM 보정 지형,
  울산은 FABDEM이며 각 자료의 조건을 그대로 따른다. 지도 사업자의 사진은 쓰지 않는다.
  같은 폴더의 도로, 강, 건물 자리는 OpenStreetMap 기여자의 자료(ODbL 1.0)로 만들었고, 시간표의 지도도 이 그림을 쓴다.
  만드는 도구는 `tools/visual_assets/build_mission_land.py`, 자료 목록은 `maps/sources.json`이다.
- 위성 화면의 지구와 하늘 자료는 NASA Earth Observatory, NASA/Goddard SVS 및 ESA/Gaia/DPAC에서 제공했다.
  세부 출처는 [자료 목록](data/workspace/space_assets/web/manifest.json)에 있다.

## 웹 GUI 실행

저장소 최상위의 `main.py`를 실행한다.

```powershell
python main.py
```

프로젝트 안의 전용 Python 환경을 자동 사용하고, 서버가 준비되면 브라우저를 연다. 종료는 `Ctrl+C`.
위성은 저장된 궤도로 표시하고, CelesTrak 실시간 요청은 라이브러리에서 켠다. OpenSky 항공기, 브이월드와 Cesium 3D 건물은 등록한 인증키에 따라 활성화된다.
세부 설명은 [웹 대시보드 안내](platform/server/web_dashboard/README.md)에 있다.

화면은 로그인 → 홈 → 작업 순서다. 홈의 카드에서 솔루션을 고르고, 그 안의 작업을 연다.

| 홈 카드 | 작업 | 주소 |
|---|---|---|
| AAM | 설계: 형상 설계, 6자유도 모델, 제어기 튜닝, 검증 비행 | `#/uam/flight_design` |
| | 비행 시뮬레이션: 자유 비행, 계획 비행, 동시 접속 비행, 비행 기록 | `#/drone` |
| | 운용: 다수 비행, 실시간 모니터링, 버티포트와 항로, 통신과 관제 분석 | `#/uam` |
| | 연구실(비밀번호): 가상 풍동, 추력 시험, 기체와 서버 연결, 영상 분석 | `#/uam/flight_lab` |
| Satellite | 위성 위치와 궤도 보기 | `#/satellite/satellite_observation` |
| | 궤도와 위성군 설계, 운용 모사 | `#/satellite/orbit_sim` |
| | 시험 장비 연결과 연동 운용 | `#/satellite/satellite_twin` |
| Cinema | 3D 모델 촬영과 비행 영상 제작 | `#/library/cinema` |

주소에 솔루션을 넣으면 홈을 건너뛴다. 왼쪽 위 로고를 누르면 홈으로 돌아간다. 밝은 화면과 어두운
화면은 사이드바나 홈의 버튼으로 바꾸며, 이 브라우저에만 기억된다.
아직 만들지 않은 단계는 "준비 중" 화면으로 보인다.

## 저장소 구조

AerODT는 항공우주 시스템을 대상으로 하는 디지털 트윈 실행 환경이다. 엔진(시뮬레이션 모델, 모델 구성, 런타임, 기록)
위에 용도별 솔루션을 조합한다. 비행 기준선은 FastPhysics와 SimpleFlight를 이용하는 쿼드 틸트로터 UAM 시뮬레이션이다.

| 자리 | 내용 |
|---|---|
| `solutions/` | AAM, Satellite, Cinema의 전용 구현. 솔루션마다의 구성은 `solutions/<그룹>/profiles/<ID>/solution.json` |
| `foundation/`, `engine/`, `models/`, `intelligence/`, `visualization/`, `communication/` | 여러 솔루션이 함께 쓰는 계산, 모델, 예측, 시각화와 외부 연결 |
| `platform/` | 서버, 공용 화면과 모듈 명세(`platform/modules/`) |
| `data/` | 기록과 재생 코드. 실행 데이터는 `data/workspace` |
| `tools/`, `tests/`, `docs/` | [도구](tools/README.md), 시험, 문서 |

폴더의 책임과 실행 경로는 [저장소 구조](docs/architecture/layout.md), 모듈과 솔루션 명세는
[솔루션 레지스트리](docs/architecture/solution_registry.md), 화면 규칙은
[디자인 규칙](platform/web/design_system/DESIGN.md)에 있다. 이 구조를 정한 이유는
[플랫폼 구조 결정](docs/adr/20261118_uam_platform_restructure.md)에 있다.

비행체 운용, 스케줄, 최적화, 제어, 센서, 위성과 드론의 계산은 C++에 있고, Python은 서버와 외부 연결과 학습을 맡는다.
계산을 고치거나 더하는 방법은 [C++ 계산](docs/architecture/native_calculations.md)에 있다.

## 개발 및 Agent 작업 규칙

이 저장소를 수정하는 개발자와 자동화 Agent는 작업 전에 루트
[`AGENTS.md`](AGENTS.md)를 읽어야 한다. 이 문서는 계층 의존성, 상태 소유권,
모델 패키지 위치, FastPhysics 이산 실행 순서, ADR 작성 대상, 로그와 완료 기록
규칙을 정한다. 코드 경계의 상세 설명은
[`docs/architecture/BOUNDARIES.md`](docs/architecture/BOUNDARIES.md)에 있다.

웹 GUI 또는 도메인 코드를 변경할 때는 루트 규칙에 더해
[`platform/web/AGENTS.md`](platform/web/AGENTS.md)를 반드시 적용한다.
특히 다음을 지킨다.

- 공용 셸과 UAM, Satellite 도메인 코드를 분리하고, 다른 도메인의 내부 구현을 직접 import하지 않는다.
- 도메인을 선택하기 전에는 네트워크 요청, 폴링, 타이머, 오디오, 무거운 계산을 시작하지 않으며, 비활성화, `pagehide` 때 모두 정리한다.
- 브라우저는 불변 `StateSnapshot`을 표현만 하며 현재 물리 상태를 소유하거나 별도 상태 저장소를 만들지 않는다.
- GUI는 저채도 청회색 항공, 관제 스타일과 기존 CSS 토큰, `.glass` 패널, 반경, 간격 체계를 따른다. 상태는 색상만으로 전달하지 않는다.
- 1280×720과 1920×1080, 작은 화면 breakpoint, 키보드 접근성, `prefers-reduced-motion`을 확인한다.
- GUI 변경은 관련 자동 시험과 브라우저 전체 시험의 기존 실패 baseline 비교, 별도 탭에서의 실제 화면 확인을 거친다. 실행 중인 사용자 비행 탭을 임의로 새로고침하거나 reset하지 않는다.

인증정보, 실행 로그, 공급자 캐시, 원본 DEM과 임시 자료는 저장소에 넣지 않는다.
GLB, ONNX, PyTorch 가중치는 Git LFS로 관리한다.

## Native UAM 검증

FastPhysics + SimpleFlight native 구성과 회귀시험은 renderer 없이 빌드한다.

```powershell
python tools/build_native.py --debug --test
```

실행별 manifest, 단계 event와 sensor sample은 로컬
`data/workspace/logs/runs`에 저장되며 Git에는 포함되지 않는다.
결정은 `docs/adr`, 검증 결과는 `docs/validation`에서 확인한다. 작업 중에 쓰는 개발 기록
`data/development_log`는 개발하는 컴퓨터에만 있고 Git에는 포함되지 않는다.

시각화와 조종석은 `python main.py`로 실행하는 CesiumJS Web Dashboard가 담당한다.
외부 원본, 실행 로그, 빌드 산출물과 DEM은 저장소에 포함하지 않는다.

## 라이선스

프로젝트는 루트 `LICENSE`의 MIT 조건을 따른다. ProjectAirSim과 제3자 구성요소의
고지는 `NOTICE.txt`에 유지한다.
