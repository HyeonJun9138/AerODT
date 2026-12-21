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

홈의 `#/aam`, `#/satellite`, `#/library/cinema/viewer`는 세 솔루션의 진입점이다. 각 솔루션의 `profiles/`가 실행할 모듈을 지정하고 `platform/modules/`가 모듈 간 의존성과 파일을 관리한다.

Python 실행 계약은 설치에 사용하던 `user_application.apps` 이름을 유지한다. 해당 이름으로 실행해도 구현 파일과 서버 리소스는 `platform/server`에서 읽는다. Python 표준 라이브러리 `platform`은 표준 모듈로 유지한다. 이전 Python 호출에 필요한 호환 파일과 배포 모델에서 경로 및 해시를 고정한 감사 대상은 기존 위치에서 관리한다.

기존 브라우저 작업 주소, 시뮬레이션·자산 식별자와 모델 격납 위치는 제품 계약이다. 소스 파일이 이동해도 기록 형식, 외부 API, C++ 헤더 이름과 빌드 대상 이름은 유지한다.

`data/workspace/build/`와 `data/workspace/environment/`는 개발·빌드용이다. 서버 데이터를 설치 폴더와 분리하는 설정은 `configs/`와 기존 운영 데이터 저장소 규약을 쓴다.
