# 세션 1 · 영상, 보정, 정답의 공통 형식

**목표**는 서로 다른 세션에서 만든 생성기·학습기·검사기가 같은 프레임을 같은 뜻으로 읽는 것이다. 선행 작업은 없다. 2와 5가 독립적으로 착수할 수 있는 작은 실행 예제까지 이 세션이 제공한다. [전체 계획과 인계 규칙](plan.md)

## 구현 범위

- 기존 카메라 메타데이터와 착륙 센서 좌표계를 확인한다. 오프라인 영상과 예측에 필요한 작은 불변 자료형·검사기를 정의한다. 새 계약 파일의 후보는 `digital_twin/contracts/landing_camera.py`다. 기록 입출력은 Data 또는 앱 조립 경계에 둔다. 실제 보정값은 기체 패키지 또는 녹화 자료를 참조한다. [기존 네이티브 카메라 계약](../../../../digital_twin/contracts/include/aerodt/digital_twin/contracts/sensor_frame.hpp) · [기존 착륙 센서 계약](../../../../digital_twin/contracts/landing_assist.py)
- 프레임의 유일 키는 `(episode_id, camera_id, frame_id)`다. `capture_ns`는 해당 에피소드 시계의 노출 시각이다. 시계 종류, 픽셀 순서 RGB, 높이·너비, 상대 파일 경로, 체크섬, 보정 ID를 적는다. 스테레오 쌍 ID, 짝 카메라, 허용 노출 시차를 정의한다. 단안은 유효한 입력 형식이다.
- 카메라 광학축은 x 오른쪽·y 아래·z 전방, 기체축은 x 앞·y 왼쪽·z 위, 길이는 m로 정한다. `T_body_from_camera`의 방향, 렌즈 모델·왜곡 계수, 초점거리·주점, 리사이즈·크롭 후 내부 보정을 예제로 설명한다. 깊이 정답과 예측은 참조 카메라의 광축 거리 `z_m`다.
- 라벨 초안은 `0 배경, 1 착륙면, 2 표식, 3 사람, 4 카트, 5 기타 가시 장애물, 255 무시`다. 표식이 덮은 픽셀을 포함한 착륙면 평가는 1과 2의 합집합이다. 사람·카트는 에피소드 안의 개체 ID를 더한다. 기둥 뒤에 완전히 가려진 사람은 그 프레임의 가시 마스크에서 제외하고 사건 주석에만 기록한다.
- 추론 입력, 감독 학습용 정답, 독립 채점용 정답을 별도 로더로 연다. 의미 예측과 기하 예측의 프레임 키, 참조 크기, 유효 마스크, 오류 이유를 작은 예제로 고정한다. 시나리오명, 정답 자세·깊이, 미래 사건은 모델 입력을 구성하는 함수까지 전달되지 않아야 한다.

## 시험과 완료 체크리스트

- [x] 외부 영상·서버·가중치 없이 작은 좌우 RGB와 단안 한 건을 생성하거나 읽는다. 소스에는 작은 생성식과 기대값을 두고 생성물은 임시 폴더 또는 실행 폴더에 둔다.
- [x] 알려진 3D 점의 좌우 픽셀과 깊이를 손계산한 수치와 대조한다. 크롭 후에도 같은 점을 가리키는지 확인한다.
- [x] 중복 키, 에피소드 안 카메라별 역순 시각, 맞지 않는 해상도·보정, 잘못 연결한 좌우 쌍, 파일 손상, 미지원 버전을 각각 식별한다. 형식 오류와 정상 단안 입력을 구별한다.
- [x] 정답 폴더를 옮겨도 입력 전용 로더로 동일한 픽셀을 읽는다. 예측 형식에 정답 좌표를 넣은 음성 시험을 포함한다.
- [x] 계약 예제와 계약 시험을 등록한다. 착륙 보조 모듈이 공동 시험 폴더 `project_support/tests/integration/landing_camera/`를 소유하며 세션 1의 계약 시험은 `test_contracts.py`다.

**인계 기록**에는 v1 형식·라벨 표의 버전, 예제 경로·해시, 검증 명령, 시험 실행 ID를 적는다. 저장 형식이 공개 패키지나 wire 형식으로 바뀌면 저장소의 ADR 규칙을 따른다.

## 인계 기록

**2026-11-25 인계.** 오프라인 형식 **v1**, 라벨 표 **v1**. 시험 실행 ID는 `20261125T072550Z-7355d301`이다. [형식·라벨·좌표 명세와 읽기 예제](../../adr/20261125_landing_camera_offline_v1.md) · [handoff.json](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/handoff.json) · [실행 manifest](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/manifest.json)

저장소 루트에서 아래 명령을 실행하면 고유한 실행 폴더에 같은 예제, 예측 두 종류, 계약 시험 결과가 생긴다. 마지막 옵션은 저장소에 설치된 Playwright·Edge로 PNG 원본도 읽는다. Python만 사용하는 환경에서는 `--with-web`을 생략한다.

```powershell
python -m user_application.apps.landing_assist.camera_example --with-tests --with-web
python -m pytest -q project_support/tests/integration/landing_camera/test_contracts.py
```

| 산출물 | SHA-256 |
| --- | --- |
| 자료 전체 | `cc89d2be68276da2fb9453b229d2292a2973cda10626129e3ede92c5afd10e10` |
| [dataset.json](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/dataset/dataset.json) | `e58cfed1be4c3ef8d9936a8400f8565c0f44cbd3627f3d8c3c1acdd0e86df42e` |
| [splits.json](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/dataset/splits.json) | `cc3b6c7dab0b36b8d1e33ce5a64051b63d3961ac85e0ee435bdc1ef99016638d` |
| [frames.jsonl](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/dataset/inputs/frames.jsonl) | `bbb9cb8ccc67ff11b0a74a82796a6a511df60e67ddf377d5963326dae8ebdba5` |
| [calibration.json](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/dataset/inputs/calibration.json) | `745c627c878f02ebd8a3f6fb136111e92baeaa9d362b9c15c2a8f32485bb22ca` |
| [semantic.jsonl](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/predictions/semantic.jsonl) | `b51bac8d4483c6b045fc88c5365b71ce38950db26b6db386ef04a29dacb69b3d` |
| [geometry.jsonl](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/predictions/geometry.jsonl) | `fee209af4e1e3d61fbccbbb2cc29646d76b0002f2a06af7e7a487d2fa0b04c5f` |

**세션 2**는 `dataset/inputs/`와 `targets/{train,validation}/`의 예제를 읽는다. e01은 정답을 손계산할 수 있는 좌우 쌍, e02는 사람 11이 가려진 좌우 쌍, e03은 보정 없는 단안이다. 세 에피소드는 각각 다른 원본 그룹이다. **세션 5**는 저장된 `predictions/`와 독립 채점 로더를 사용한다. 단안 행에는 의미 예측과 짝 없음 사유가 함께 남는다.

계약 시험 **33개 통과**. 정답 폴더를 옮기고 자료·분할 메타데이터를 없앤 뒤에도 RGB와 예측 파일의 지문이 일치했다. 오프라인 Edge가 다섯 PNG를 직접 해독해 e01의 좌 (17,12)·우 (15,12), e02의 가림을 확인했다. 두 Python 환경에서 독립적으로 생성한 자료 지문도 같았다. 이 fixture가 검증하는 범위는 파일·기하·로더의 계약이며 학습 성적, 실촬영 보정 정확도와 운용 지연은 후속 측정 항목이다. [시험 결과](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/contract_tests.xml) · [브라우저 관측](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/browser_rgb.json) · [예제 화면](../../../../data/workspace/logs/runs/20261125T072550Z-7355d301/browser_rgb.png)

모듈에서 내보낸 별도 폴더에서도 계약 시험 33개가 통과했고 자료·예측 파일 54개의 해시가 같았다. 전체 `landing_assist` 묶음을 내보낼 때 기존 시각 자산 등의 import 오류 21개가 남아 명령 종료 코드는 1이다. 작업 전후 동일한 항목과 원인임을 별도 비교했다. [격리 재현과 내보내기 비교](../../../../data/workspace/logs/runs/20261125T072831Z-19f25dce/comparison.json)

## 목표 모드 요청문

```text
목표 모드로 AeroDT 영상 착륙 보조의 세션 1을 구현해줘. 저장소의 AGENTS.md와 project_support/docs/plans/uam_camera_landing_training/plan.md, 같은 폴더의 session_01_contracts.md를 읽고 영상·시각·보정·정답·예측의 오프라인 v1 형식을 고정해줘. 작은 단안·스테레오 예제와 정상·오류·정답 분리 시험을 직접 실행해줘. 세션 2와 5가 그 예제를 읽을 수 있도록 재현 명령, 실행 ID, 자료 해시를 이 작업지의 인계 기록에 남기면 완료야. 실제 장비와 운항 서버 연결은 별도 작업이야.
```
