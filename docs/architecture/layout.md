# AerODT 저장소 구조

| 폴더 | 구현과 자료 |
|---|---|
| `foundation/` | 공용 수학, 시간, 좌표와 단위 |
| `engine/` | 계약, 동역학, 제어, 시뮬레이션, 실행 상태와 디지털 트윈 연결 |
| `solutions/` | AAM, Satellite, Cinema의 전용 기능과 실행 명세 |
| `models/` | 정적 모델 패키지, 자산, 스키마와 모델 변환 |
| `intelligence/` | 학습, 추론, 예측 알고리즘 |
| `visualization/` | Cesium, 공용 지도, 지형, 카메라, 기상과 렌더링 |
| `communication/` | HTTP, WebSocket, 네이티브 통신과 외부 데이터 |
| `platform/` | 서버 실행, 웹 셸과 공용 GUI, 모듈 명세 |
| `data/` | 수집, 실행 기록, 저장과 개발용 작업공간 |
| `configs/` | 서버와 시뮬레이션 설정 |
| `tests/` | 통합, 임무, 브라우저와 모델 검증 |
| `docs/` | 구조 결정, 실행 방법, 평가 기록 |
| `tools/` | Windows 배포, 납품 내보내기, 모델과 지도 데이터 도구 |
| `third_party/` | 저장소에 넣은 바깥 코드. Python과 C++를 잇는 pybind11 |

계층 폴더 안에서 `include/`는 C++ 공개 선언, `src/`는 계산, `bindings/`는 Python에 내보내는 부분이다. 이름이 같은
Python 파일은 그 이름을 넘겨주기만 한다. 규칙은 [C++ 계산](native_calculations.md)에 있다.

홈의 `#/aam`, `#/satellite`, `#/library/cinema/viewer`는 세 솔루션의 진입점이다. 각 솔루션의 `profiles/`가 실행할 모듈을 지정하고 `platform/modules/`가 모듈 간 의존성과 파일을 관리한다.

Python 소스 루트는 저장소 루트와 그 아래의 `platform/` 두 곳이다.
서버는 `server.web_dashboard` 등으로 가져온다. `platform/__init__.py`를 만들면
동명의 표준 라이브러리를 가리므로 이 위치에는 패키지 초기화 파일을 두지 않는다.

- 일반 실행은 `python main.py`를 쓴다.
- 개별 명령은 해당 가상환경에서 `python main.py -m server.simulation_host.setup_master`처럼 실행한다.
- IDE에서 직접 가져올 때는 위 두 소스 루트를 설정한다. PowerShell에서 저장소 루트의
  `$env:PYTHONPATH = (Resolve-Path .\platform).Path`로 지정해도 된다.
- 학습 예약 작업은 학습용 Python에서 `main.py -m server.drone_urban_training`을 실행한다.
  배포와 시험, 모듈 내보내기도 같은 소스 루트를 사용한다.
- 코드가 속한 폴더에서 직접 가져온다. 예측 모델의 검증 기록은 [경로와 해시 계약](../adr/20261221_canonical_python_paths.md)을 따른다.
  옛 웹 주소의 연결은 `platform/web/solution_asset_paths.json`에서 관리한다.

기존 브라우저 작업 주소, 시뮬레이션, 자산 식별자와 모델 격납 위치는 제품 계약이다. 소스 파일이 이동해도 기록 형식과 외부 API는 유지한다. C++ 헤더의 경로와 이름공간은 놓인 폴더를 따른다.

`data/workspace/build/`와 `data/workspace/environment/`는 개발, 빌드용이다. 서버 데이터를 설치 폴더와 분리하는 설정은 `configs/`와 기존 운영 데이터 저장소 규약을 쓴다.
