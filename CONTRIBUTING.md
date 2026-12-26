# AerODT 공동 개발 규칙

**기능 하나에 작업 브랜치 하나를 쓴다. 팀원이 변경을 제안하면 저장소 소유자가 검토해 `main`에 병합한다.** 운영 서버 반영은 소유자가 별도로 결정한다.

브랜치는 여러 사람이 같은 출발점에서 각자 변경을 기록할 수 있는 작업 공간이다. 예를 들어 위성 담당자와 AAM 담당자는 아래처럼 서로 다른 이름으로 작업한다.

```text
main ┬─ feat/satellite/revisit-map ── PR ── 소유자 검토 ──┬─ main
     └─ fix/aam/fato-takeoff ─────── PR ── 소유자 검토 ──┘
```

| 단계 | 담당 | 완료 기준 |
|---|---|---|
| 착수 | 작업자 | 이슈에 목표, 담당자, 수정할 모듈과 완료 조건을 적고 진행 중인 작업과 겹치는지 확인한다. |
| 개발 | 작업자 | 최신 `origin/main`에서 브랜치를 만들고, 기존 기능을 찾아 재사용한다. |
| 검토 요청 | 작업자 | 변경 제안인 Pull Request(PR)의 대상은 `main`으로 지정한다. 작업 중이면 초안으로 열고 검증을 마치면 리뷰를 요청한다. |
| 병합 | 소유자 | 변경 범위, 검증 결과와 호환성을 확인하고 **Squash and merge**로 한 작업을 한 커밋으로 남긴다. |
| 배포 | 소유자 | 배포할 커밋을 지정하고 운영 데이터, 복구 지점, 활성 세션을 확인한 뒤 반영한다. |

## 1. 브랜치와 작업 폴더

공동 기준은 `main` 하나다. 장기 `develop` 브랜치나 개인별 통합 브랜치는 두지 않는다. GitHub에서 `main`을 갱신할 수 있는 사람은 저장소 소유자뿐이다. 팀원은 본인의 GitHub 계정으로 작업한다. 소유자 계정이나 토큰을 공유하지 않는다.

소유자는 다른 팀원의 승인 없이 병합하거나 직접 반영할 수 있다. 팀원 PR의 검토 담당자는 [CODEOWNERS](docs/CODEOWNERS)에 지정한다. 브랜치 이름, 검증 결과와 병합 방식은 리뷰에서 확인한다.

- 사람은 `<종류>/<영역>/<짧은-설명>`, Codex가 만드는 브랜치는 `codex/<종류>/<영역>/<짧은-설명>`을 쓴다. 설명은 영문 소문자와 하이픈으로 적는다.
- 종류는 `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `hotfix` 중에서 고른다. 영역은 `aam`, `satellite`, `cinema`, `engine`, `models`, `platform`, `visualization`, `repo` 등 주된 변경 위치를 쓴다.
- 좋은 예는 `feat/satellite/revisit-map`, `fix/aam/fato-takeoff`, `refactor/visualization/camera`다. 기체나 솔루션 하나를 여러 명이 맡아도 작업별로 나눈다.
- 운영 서버 폴더에서 브랜치를 전환하거나 시험하지 않는다. 각자 개발용 복제본을 쓴다. 같은 PC에서 작업을 병행하면 브랜치마다 별도 작업 폴더를 둔다. Git 객체를 빌리는 `clone --shared`는 사용하지 않는다.

### 위성 재방문 지도 작업 예시

처음 한 번은 Git LFS를 설치하고 개발용 상위 폴더에서 복제한다. 이어서 [새 PC 준비 절차](README.md#새-pc에서-준비하기)를 따른다.

```powershell
git clone https://github.com/HyeonJun9138/AerODT.git AerODT-dev
Set-Location AerODT-dev
git lfs install --local
git lfs pull
```

새 작업은 개발용 폴더에서 시작한다. `git status`에 다른 작업이 남아 있으면 먼저 해당 작업을 마치거나 별도 작업 폴더를 만든다.

```powershell
git status --short --branch
git fetch origin
git switch --no-track -c feat/satellite/revisit-map origin/main
```

같은 PC에 운영 서버가 있으면 개발용 복제본에서 비어 있는 포트를 고른다. 예를 들어 `python main.py --host 127.0.0.1 --port 18770 --reuse`로 실행한다. 운영 포트 8766과 운영 DB, 사용자 세션을 시험에 사용하지 않는다.

구현과 검증이 끝나면 이번 작업에 필요한 파일만 올린다. 예제의 파일 경로와 커밋 제목은 실제 변경에 맞춰 고른다.

```powershell
git add -- solutions/satellite/orbit_design/ui/orbit_drawings.js
git add -- tests/web_live/browser/orbit_design_studio.test.mjs configs/simulation_host/updates.json
git diff --cached --stat
git diff --cached --check
git diff --cached
git commit -m "feat(satellite) 관측 지점별 재방문 간격 표시"
git push -u origin HEAD
```

GitHub에서 대상이 `main`인 PR을 열고 [양식](docs/pull_request_template.md)을 채운다. 커밋과 PR 제목은 `종류(영역) 변경 요약`으로 쓴다. 리뷰 중 수정은 같은 브랜치에 추가한다. 병합 후 원격 작업 브랜치를 정리하고 다음 일은 최신 `origin/main`에서 다시 시작한다.

## 2. 새 기능을 어디에 둘지 결정하는 순서

1. 먼저 [저장소 구조](docs/architecture/layout.md)와 [모듈 목록](platform/modules/)에서 같은 기능과 소유 모듈을 찾는다. 기존 공개 함수나 컴포넌트로 해결되면 그대로 사용한다.
2. 한 솔루션만 쓰는 임무 규칙, 상태 전환, 전용 화면은 해당 솔루션에 둔다. 이름만 비슷하고 계산 조건이 다르면 서로의 화면이나 내부 상태를 직접 가져다 쓰지 않는다.
3. 두 곳 이상에서 의미, 입력 단위, 출력과 오류 처리가 같으면 공용 부분을 분리한다. 기존 호출자의 결과를 비교하는 시험을 먼저 만들고, 공용화와 기능 변경은 별도 PR로 나눈다.
4. 새 계산은 C++로 쓰고 [C++ 계산](docs/architecture/native_calculations.md)의 자리와 이름을 따른다. 웹 서버, 계정, 외부 연결, 학습은 Python에 둔다.
5. 새 파일은 [모듈 명세](docs/architecture/solution_registry.md)의 `owns` 경로에 한 번만 포함한다. 다른 모듈의 구현을 쓰면 `requires`를 확인하고 `must_not_import` 경계를 지킨다. 기능 조합은 `solutions/<그룹>/profiles/<ID>/solution.json`에서 정한다.

| 변경할 내용 | 먼저 볼 위치 |
|---|---|
| 설계, 비행 시뮬레이션, 운용, 연구실 | [solutions/aam](solutions/aam/) |
| 위성 궤도 설계, 임무 모사, 운용과 검증 | [solutions/satellite](solutions/satellite/) |
| 촬영 구도, 모델 조작, 영상 내보내기 | [solutions/cinema](solutions/cinema/) |
| 좌표, 단위, 수학, 시뮬레이션 계약, 물리, 현재 상태 | [foundation](foundation/), [engine](engine/) |
| 기체, 시설, 시각 자산, 학습과 추론 | [models](models/), [intelligence](intelligence/) |
| Cesium 장면, 지도, 지형, 카메라, 공용 GUI, 언어 | [visualization/web](visualization/web/), [platform/web](platform/web/) |
| 외부 연동, 기록, 재생, 서버 조립과 운용 설정 | [communication](communication/), [data](data/), [platform/server](platform/server/), [configs](configs/) |

### 위성 재방문 간격을 표시할 때

[궤도 설계 분석](solutions/satellite/orbit_design/analysis.py)은 [임무 모사의 궤도 기하 계산](solutions/satellite/mission_simulation/orbit.py)을 재사용한다. 재방문 간격을 색으로 표시할 때는 [위성 화면](solutions/satellite/orbit_design/ui/)에서 계산 결과를 그린다. 화면에서 궤도를 다시 계산하지 않는다. [orbit_studio](platform/modules/orbit_studio.module.json)의 의존성과 [OrbitSim 구성](solutions/satellite/profiles/orbit_sim/solution.json)을 함께 확인한다.

### AAM과 Cinema에서 카메라를 부드럽게 움직일 때

두 솔루션이 같은 카메라 보간을 쓰면 보간 계산은 공용 시각화에 둔다. 이륙 때 어느 시점을 고를지, 촬영 중 언제 장면을 바꿀지는 각 솔루션이 정한다. 엔진의 현재 상태는 런타임이 소유하며 화면은 불변 스냅샷을 읽는다.

## 3. 충돌과 회귀를 줄이는 방법

- 같은 파일이나 API를 두 명이 바꾸면 이슈에서 공용 부분 담당자와 병합 순서를 먼저 정한다. 공용 계약을 먼저 병합하고 각 기능 브랜치에서 `git fetch origin`, `git merge origin/main`을 실행한 뒤 다시 시험한다.
- 충돌은 작업 브랜치에서 해결한다. 남의 변경을 통째로 덮거나 공유 브랜치에 강제 푸시하지 않는다. 모델, 이미지처럼 합치기 어려운 파일은 편집자를 한 명으로 정한다.
- 공개 API, 통신 형식, 모델 패키지 형식이 바뀌면 [ADR](docs/adr/)에 호환 방법과 영향을 적는다. 기존 URL, 솔루션 ID, 저장 기록과 모델 식별자가 계속 유효한지 확인한다.
- 프로그램, 모델, 배포 설정이 달라지면 [업데이트 내역](configs/simulation_host/updates.json) 끝에 한 작업당 한 항목을 추가한다. 한국어와 영어를 같은 순서로 적고 버전은 서버에 맡긴다. 충돌하면 먼저 병합된 항목을 유지하고 내 항목을 끝에 붙인다. 문서, 시험만 바뀌면 생략한다.
- 회원 DB, API 키, 비밀번호, 인증 파일, 개인 PC 경로, 캐시, 로그와 로컬 가상환경은 올리지 않는다. 이미 버전 관리하는 배포용 자산은 [Git LFS 규칙](.gitattributes)을 따른다. `data/workspace` 전체를 강제로 추가하지 않는다.

## 4. 리뷰를 요청하기 전

저장소 루트에서 변경한 기능의 시험과 관련 공용 검사를 실행한다. C++를 고쳤으면 먼저 `python tools/build_calculation.py --all`로 빌드한다. 시험은 스스로 빌드하지 않는다. 아래는 Windows PowerShell 기준이다.

```powershell
$python = ".\data\workspace\environment\web_venv\Scripts\python.exe"
& $python -B -m pytest --import-mode=importlib -q tests/integration/test_module_boundaries.py tests/integration/test_solution_registry.py
& $python -B -m pytest --import-mode=importlib -q tests/web_live/test_server_restart.py
node --test tests/web_live/browser/orbit_design_studio.test.mjs
```

| 변경 범위 | PR에 남길 증거 |
|---|---|
| C++ 계산 | [C++ 계산](docs/architecture/native_calculations.md)의 비교 도구로 앞의 버전과 견준 결과(비교한 수, 다른 수), 관련 시험, `python tools/build_calculation.py --all --portable`, 메모리를 보는 `--sanitize` 비교 |
| 문서, 규칙 | 링크와 경로, 명령 예시 확인 결과 |
| 모듈, 프로필, 업데이트 내역 | 위 Python 검사와 관련 솔루션의 설치 상태. 빈 폴더만 있어도 통과하는 경로는 새 복제본에서 재검사 |
| 웹 화면 | [GUI 규칙](platform/web/AGENTS.md)과 [디자인 규칙](platform/web/design_system/DESIGN.md)에 따른 브라우저 시험, 한국어와 영어와 화면 크기별 확인. 위 Node 명령은 위성 화면의 개별 시험 예시 |
| 엔진, 비행, 공용 기능 | 변경 전후 비교, 관련 [임무 시험](tests/validation/), 영향받는 각 솔루션의 실제 동작. 시뮬레이션 완료 판단에는 UAM 임무와 Cesium/Web 실행 증거를 함께 남김 |

화면은 기존 색상, 간격, 패널을 재사용한다. 홈과 공용 셸은 [언어 모듈](platform/web/shell/home_language.js), 내부 문구는 [영어 구문집](platform/web/language/en/)을 먼저 확인한다. 비활성 솔루션의 타이머, 네트워크, 오디오가 중지되는지 살핀다.

PR에는 실행한 명령과 결과, 확인하지 못한 범위와 되돌리는 방법을 적는다. 소유자는 최신 변경을 검토한 뒤 병합한다. 긴급 복구는 소유자가 마지막 정상 버전을 복원하고 필요한 경우 `git revert`로 되돌림 커밋을 남긴다. 운영 중인 사용자의 화면이나 서버는 검증을 위해 재시작하지 않는다.
