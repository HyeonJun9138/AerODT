# 정기 UAM 정적 메시 배치 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 정기 운항 기체의 움직임과 외관을 유지하면서 고정 glTF primitive를 오프라인에서 병합하고, 실제 근거리 FPS가 나아질 때에만 제품 카탈로그에 채택한다.

**Architecture:** 원본 GLB와 `asset.json`을 읽어 활성 scene의 움직임 경계를 계산한다. 경계 안의 호환되는 불투명 삼각형만 로컬 좌표로 굽고 파생 GLB에 병합한다. 생성물은 먼저 `data/workspace`에 두고, Cesium 기능·영상·성능 A/B가 모두 통과해야 자산 경로를 변경한다.

**Tech Stack:** Python 3, NumPy, 기존 `split_rotor_nodes.py` GLB 읽기/쓰기, Khronos glTF validator, CesiumJS/격리 Edge Playwright.

**Spec:** `project_support/docs/superpowers/specs/2026-09-27-uam-static-mesh-batching-design.md`

## Global Constraints

- 물리·교통관리·비행계획, 기체 표시 대수, 모델 허용 대수는 변경하지 않는다.
- 원본 `flight_visual` GLB를 덮어쓰지 않는다. 현재 입력 SHA를 고정하고 다른 작업의 자산 편집과 충돌하지 않는다.
- 회전자, 틸트, 조종면, 문, 탑승자 노드 이름과 자식 관계 및 조작 가능성을 유지한다.
- 투명·skin·morph·비삼각형·알 수 없는 확장·음수 determinant는 첫 구현에서 병합하지 않는다.
- 변환 후 품질, 동작, 근거리·재방문 p95/p99, 긴 프레임, 로드·메모리, 누락 표시를 검증한 뒤에만 카탈로그를 바꾼다.

## Review Focus

1. 비활성 scene의 mesh를 active primitive 수에 잘못 더하거나, 활성 scene에서 같은 mesh를 여러 노드가 쓰는 경우 일부 인스턴스를 빠뜨리는가.
2. `getNode`로 조작하는 부모의 고정 자식이 다른 움직임 경계로 넘어가거나 부모 변환을 두 번 받는가.
3. 반사/음수 scale, tangent handedness, 단위 normal 등 변환이 부정확해 외관이 바뀌는가.
4. 정점 속성·UV·material/확장·투명 정렬을 깨거나, index 오버플로/4바이트 정렬로 glTF가 무효가 되는가.
5. 부품 기능과 외관이 보존되어도 GLB 크기·GPU 업로드가 늘어 실측 FPS 또는 긴 프레임이 악화되는가.

### Task 1: 안전한 병합 후보 인벤토리

**Files:** `project_support/tools/visual_assets/static_mesh_batch.py`, `project_support/tests/web_live/test_static_mesh_batch.py`.

**Interface:** `inventory(document: dict, metadata: dict) -> dict`는 활성 primitive 수, 제외 사유, 움직임 경계별 병합 그룹과 개별 원본 node/primitive를 돌려준다. 실제 파일을 쓰지 않는다.

- [x] synthetic 활성/비활성 scene, 인스턴스 공유, 이름 참조, animation/skin, 투명·morph·확장·음수 scale 시험을 먼저 작성한다.
- [x] 시험의 올바른 실패를 확인한다.
- [x] 노드 그래프와 속성 서명을 계산하고 모든 활성 primitive를 그룹 또는 명시적인 제외 이유 하나로 분류한다.
- [x] 집중 시험과 실제 KP2A/AMVLab 입력 SHA·분류 총합을 확인한다. 보고서를 `data/workspace`에 둔다.
- [x] 코드와 시험을 커밋한다.

### Task 2: 파생 GLB 변환

**Files:** `project_support/tools/visual_assets/static_mesh_batch.py`, `project_support/tests/web_live/test_static_mesh_batch.py`.

**Interface:** `batch_glb(source: Path, metadata: dict, output: Path, expected_sha256: str) -> dict`는 입력 검증 후 출력과 primitive 보존/병합 보고서를 만든다. 원본에는 쓰지 않는다.

- [x] 복수 노드의 translation/rotation/scale, normal/tangent, UV, 색상, 32-bit index, 원본 노드 유지 시험을 추가한다. 정수 색상 보존은 실패 재현 뒤 수정했다.
- [x] 같은 경계·material·속성의 호환 primitive만 병합한다. 음수 determinant와 불명확한 primitive는 보존한다.
- [x] 모든 원본 활성 primitive가 출력 mesh 또는 보존된 원본 mesh에 정확히 한 번 기여했는지 검사한다.
- [x] synthetic 출력에 Khronos validator 0 error와 결정적 재실행을 확인한다.
- [x] 도구·시험을 커밋한다.

### Task 3: KP2A 실제 모델 기능·영상 검증

**Files:** 파생 출력은 `data/workspace/visual_assets/static_batch/`에만 둔다. 시험 도구는 `project_support/tools/visual_assets/` 아래에 둔다.

- [x] 현재 KP2A 원본 SHA를 고정하고 원본 변경이 없음을 확인한다.
- [x] 실제 KP2A 파생 GLB를 만들고 glTF validator 0 error, 활성 primitive 수 감소, 제외 사유 전체 설명을 확인한다.
- [x] 격리 Cesium에서 기본·회전자·틸트 0/45/90·조종면·문·탑승자·카메라 anchor를 비교한다. 36개 이름 참조, 조종면 행렬, 탑승자 0/6 토글과 실제 cockpit projection을 양쪽에서 확인했다.
- [x] 고정 카메라 외부/실내 원본·파생 이미지에서 윤곽·유리·재료·계기·좌석 손실이 없는지 확인한다. 12개 모델 화면과 3개 계기 투영 화면의 차이는 각각 0~11픽셀/1280×720이고 렌더 오류는 없다.

### Task 4: 반복 성능 A/B와 채택 결정

- [x] 동일 장면·자산 수·카메라·설정으로 격리 Edge에서 원본/파생 순서 교차를 3회 실행한다. 각 측정 구간의 표시 모델 대수도 일치했다.
- [ ] 근접 진입·재방문 p95/p99, 최대 프레임, 로드 시간, 메모리/GPU, 보이는 모델 대수와 누락 프레임을 비교한다.
- [ ] 개선이 반복되고 품질·기능이 보존될 때만 KP2A 카탈로그를 변경한다. 그렇지 않으면 파생 자산은 시험 기록에만 남긴다.
- [ ] KP2A가 채택되면 동일 절차를 AMVLab에 반복한다.
- [ ] 전체 브라우저·native validation, 실제 Cesium 실행과 개발 로그를 남긴다.
