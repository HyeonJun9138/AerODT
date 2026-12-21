# AerODT 솔루션 중심 구조 이전

2026-12-21 승인한 구조는 `solutions/aam`, `solutions/satellite`, `solutions/cinema`를 홈의 세 선택지와 대응시킨다. 공용 모듈 명세의 위치는 `platform/modules`다. `platform` 아래에는 Python 패키지 초기화 파일을 두지 않는다. Python 표준 라이브러리 `platform`과 충돌할 수 있기 때문이다.

## 첫 이전 범위

| 구성 | 소스 위치 |
|---|---|
| 제품별 실행 명세 | `solutions/<group>/profiles/<id>/solution.json` |
| 모듈 소유 범위와 의존성 | `platform/modules/<id>.module.json` |
| 네이티브 상태와 입력 계약 | `engine/contracts/` |
| 비행체 설계 도구 연동 | `solutions/aam/aircraft_design/` |
| 비행체 분석, 튜닝과 시험 백엔드 | `solutions/aam/aircraft_analysis/` |
| 위성 궤도 설계 계산과 화면 | `solutions/satellite/orbit_design/` |
| 시네마 이미지·영상 내보내기 | `solutions/cinema/export/` |

홈의 `#/aam`은 비행체 설계, 비행체 분석, 비행 시뮬레이션, 통합 운항으로 연결한다. `#/aircraft`도 같은 화면을 연다. `uam`, `drone`, `satellite`, `library`는 기존 실행·기록 식별자다. 서버의 솔루션 카탈로그는 같은 식별자와 응답 규격을 사용한다. 내보내기 도구는 `uam/design_analysis`와 `aam/design_analysis` 모두에서 같은 명세를 찾는다.

위성 설계와 시네마 내보내기의 주소는 기존 정적 파일 경로를 사용한다. 같은 정적 파일 처리기가 새 경로의 파일을 읽어 압축 캐시 한도와 캐시 확인 방식을 공유한다. 재배치한 파일의 본문과 브라우저 import 주소를 보존해 동일한 모듈이 두 번 로드되는 것을 막는다.

네이티브 계약은 기존 CMake 대상과 `#include` 이름을 유지한다. 배포 빌드는 새 경로를 읽고 기존 프런트 틸트 납품 도구는 같은 묶음 내부 경로를 생성한다. Python 계약, FastPhysics와 SimpleFlight의 연산 경로는 이 단계에서 그대로 쓴다.

## 전체 구조에서의 실행 경로

격리된 Windows 작업본에서 브라우저 주소, 모델 로딩, 계산 결과, 모듈 내보내기와 임무 검증을 대조한다. 운영 저장소와 기존 운영 프로세스에는 연결하지 않는다.

공용 엔진과 실행 코드는 `engine`, 모델은 `models`, 지능화 구현은 `intelligence`, 장면과 렌더링은 `visualization`으로 옮겼다. 솔루션별 웹 화면은 `solutions`에서, 공용 웹과 서버는 `platform`에서 제공한다. 설정은 `configs`, 시험·문서·도구는 각 최상위 폴더에서 찾는다. 이후 임시 진입점을 제거했다. [현재 실행 계약](20261221_canonical_python_paths.md)을 따른다.

솔루션 자산의 이전 URL은 동일 기능의 새 주소로 연결된다. 공용 자산의 캐시와 빌드 산출물의 기본 탐색은 기존 동작을 보존한다. 최종 검증과 범위는 [개발 기록](../../data/development_log/CURRENT.md)에 정리했다.
