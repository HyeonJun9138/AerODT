# 솔루션 레지스트리

AerODT는 엔진 위에 용도별 솔루션을 조합한다. 이 폴더의 레지스트리가 `solutions/`와 `platform/modules/`에서 실행 명세를 읽는다.
결정 배경은 `docs/adr/20261118_uam_platform_restructure.md`.

## 모듈 (`platform/modules/<id>.module.json`)

떼어 줄 수 있는 가장 작은 단위. 박사논문 아키텍처의 블록 하나에 해당한다.

| 필드 | 뜻 |
|---|---|
| `module`, `label`, `group`, `thesis_block`, `summary` | 이름과 소속 |
| `status` | `available`(이 저장소에 있음) 또는 `planned`(아직 없음) |
| `owns` | 이 모듈이 소유한 경로. 한 경로는 한 모듈만 소유한다 |
| `requires` | 이 모듈이 import하거나 자료를 읽는 다른 모듈. 납품 묶음이 이것을 따라간다 |
| `must_not_import` | 이 모듈의 Python 파일이 import하면 안 되는 이름 접두사 |
| `known_violations` | 지금 남아 있는 경계 위반. 개편의 작업 목록이며, 고치면 지운다 |

`tests/integration/test_module_boundaries.py`가 소유 중복, 경로 존재, 금지 import,
의존 선언 누락을 검사한다. `docs/`, `tests/`, `tools/`, `third_party/` 밖의 모든 파일은 정확히 한 모듈의 소유다. 폴더 전체가 한
모듈의 것이면 폴더를 적고, 여러 모듈의 파일이 섞인 폴더는 파일마다 적는다. 새 파일을 만들면 어느 모듈의 소유인지 `owns`에 적는다.
소유가 없는 파일은 시험의 `WITHOUT_A_MODULE`에 적힌 저장소 공통 파일뿐이며, 이 목록에는 더하지 않는다.

## 솔루션 (`solutions/<group>/profiles/<id>/solution.json`)

홈의 솔루션 선택 화면은 AAM, Satellite, Cinema 세 카드로 구성한다. AAM은 설계, 비행 시뮬레이션, 운용으로 나누고, 가상 풍동과 추력 시험, 시험 중인 기능은 연구실 단추 뒤에 둔다(`docs/adr/20261226_aam_frame.md`). 런타임과 기존 URL에 쓰이는 `domain`과 `solution`은 각 명세에서 읽는다.

| 필드 | 뜻 |
|---|---|
| `label`, `line`, `icon`, `order` | 카드에 보이는 이름, 한 줄, 아이콘, 순서 |
| `home_domain` | 홈에서 작업을 묶는 키다. 생략하면 `domain`과 같다. 화면의 카드 이름과 독립적으로 실행 주소, 지도, 서버 경로의 기존 도메인 식별자를 유지한다. |
| `requires`, `optional` | 필요한 모듈, 있으면 쓰는 모듈 |
| `needs_link` | 물리 연결이 있어야 쓸모가 있는가 |
| `stages[].items[]` | 작업공간 rail의 단계와 항목. `opens`는 작업면(`environment`, `simulation`, `stakeholders`, `prediction`, `analysis`, `live`, `library`, `vertiport`), 없으면 준비 중 화면. `line`과 `use_now`는 준비 중 화면의 한 줄과 대안. `"locked": true`면 보이되 눌리지 않는다(기능은 있으나 그 솔루션에 맞게 다시 담는 중). 지우면 다시 열린다 |
| `library` | `false`면 rail 끝의 라이브러리 버튼을 두지 않는다 |
| `entry` | `"modes"`는 전체 화면 모드 선택, `"studio"`는 카드에서 곧바로 여는 작업실 하나(Library의 3D 모델, 항목의 `groups`가 보여 줄 모델 묶음), `"planned"`는 준비 중인 솔루션(진입 잠금). 기본값은 `"workspace"`(지구와 rail) |

상태는 `registry.py`가 솔루션 진입점과 모듈 설치 여부로 정한다. 값은 `ready`, `needs_link`, `not_installed`, `planned`다.
서버는 `GET /api/v1/solutions`로 이 결과를 읽기 전용으로 알려 준다.

## 필요한 부분만 넘기기

```powershell
data\workspace\environment\web_venv\Scripts\python.exe tools\export_solution.py --solution uam/design_analysis
data\workspace\environment\web_venv\Scripts\python.exe tools\export_solution.py --modules role_agent_psu --name psu_kit
```

`data/workspace/exports/<name>/`에 모듈의 소유 경로와 그 Python import를 복사하고, 소유 모듈을 격리된
인터프리터로 import해 `bundle.json`에 결과를 남긴다. 이 PC에 설치하지 않은 외부 패키지(torch, cv2)는 이름만 알린다. C++ 계산은 소스와 함께, 이 저장소에
빌드해 둔 확장 모듈도 복사한다. 묶는 동안 새로 빌드하지는 않는다.
