# KP-2A High-Fidelity Visual Upgrade Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** KP-2A의 원본 정체성과 표식을 보존하면서 웹 비행 모델의 틸트 기계, 프로펠러, 도어와 외장을 근접 화면에서도 설득력 있게 개선한다.

**Architecture:** 외부 Unreal 원본의 노출 부품만 작업공간으로 추출한다. 기존 획득 `model.glb`와 백엔드는 그대로 두고, 현재 객실이 들어간 KP-2A 파생 GLB를 명시적 입력으로 받아 정밀 부품과 외장 디테일을 추가한 새 파생 GLB를 만든다. 브라우저는 현재 `rotor_radps`와 `tilt_deg`로 로터 및 추가 링크만 구동한다.

**Tech Stack:** Unreal 5.5 Python/glTF exporter, Python 3·NumPy·Pillow, glTF 2.0, CesiumJS, Node.js test runner, pytest.

**Spec:** `project_support/docs/superpowers/specs/2026-09-23-kp2a-high-fidelity-visual-design.md`

## Global Constraints

- KP-2A만 수정한다. FastPhysics, SimpleFlight, native actuator, 서버 API와 운항 판단은 변경하지 않는다.
- 획득 `model.glb`, KADA·비범 로고 PNG, 외부 DTAMFramework의 Content 자산은 수정하지 않는다. 외부 대용량 원본을 저장소에 복사하지 않는다.
- 앞 로터 두 개만 틸트하고 뒤 로터 두 개는 수직으로 유지한다. 참조 이미지의 5엽·직경·스트로크를 확인 없이 확정 제원으로 쓰지 않는다.
- 링크 표시 앵커 간극은 표시 크기로 5 mm 이하이며 0~90°를 1° 간격으로 검사한다.
- 현재 작업 트리의 타인 변경은 되돌리지 않는다. 특히 `build_detailed_cabins.py`, `cabin_detail_geometry.py`, 현재 KP-2A `asset.json` 및 `detailed_cabin_model.glb`는 작업 시작 때 해시와 상태를 기록하고, 명시적 입력으로만 읽는다.
- 외부 원천 해시가 바뀌거나 기대한 부품을 찾지 못하면 제작을 중지한다. 정상처럼 보이는 대체 형상을 임의로 내보내지 않는다.

## Review Focus

1. 원본에 같은 이름의 노출 부품이 없거나 중복되면 잘못된 부품을 선택하지 않고 추출을 실패시킨다. Task 1의 누락·중복 시험이 담당한다.
2. 고해상도 추출과 웹 기준 모델의 좌표가 달라져 프로펠러가 붐에서 벗어나면 결과를 쓰지 않는다. Task 2의 대응점 잔차와 축 시험이 담당한다.
3. RPM이 0, 음수, 누락이거나 탭이 오래 멈췄다 돌아올 때 로터와 흐림 표시가 멈춤 상태를 어기지 않는다. Task 4의 입력 경계 시험이 담당한다.
4. 0°/90° 사이에서 링크가 떨어지거나 도어 손잡이만 남으면 게시하지 않는다. Task 3과 5의 전각도·부모 노드 시험이 담당한다.
5. 객실 파생 입력이 동시에 변경되어 새 외장이 오래된 객실을 덮어쓰면 안 된다. Task 6의 입력 해시 재검사와 원자적 게시 시험이 담당한다.

---

### Task 1: KP-2A 원본 부품의 재현 가능한 선별 추출

**Files:**
- Create: `project_support/tools/visual_assets/kp2a_source_parts.py`
- Modify: `project_support/tools/visual_assets/export_unreal_asset_gltf.py` (블루프린트의 부품 순회 부분만)
- Test: `project_support/tests/visual_assets/test_kp2a_source_parts.py`

**Interfaces:**
- Consumes: Unreal 블루프린트 MeshComponent의 `get_name()` 목록 및 기존 exporter의 `AERODT_EXPORT_OUTPUT`.
- Produces: `select_kp2a_components(names: list[str]) -> set[str]`; 작업공간의 고해상도 부품 GLB와 이름·원천 해시·추출 설정 JSON.

- [ ] **Step 1: 실패 시험 작성.** 시험 파일은 기존 시각 자산 통합 시험처럼 도구 폴더를 `sys.path`에 추가한다. 앞 좌우 틸트, 커버, 앞뒤 CW/CCW 프로펠러, 모터·감속기·인버터만 고르고 배터리와 블루프린트 외피는 배제한다. 필수 두 앞 로터 중 하나가 없거나 같은 이름이 둘이면 `ValueError`를 기대한다.

```python
def test_kp2a_selection_rejects_missing_and_duplicate_front_rotor():
    from kp2a_source_parts import select_kp2a_components
    names = ['KP2A_TiltRotor_L', 'KP2A_TiltRotor_R',
             'KP2A_PublicParts_PropellerA_CW_L', 'KP2A_PublicParts_PropellerA_CCW_R',
             'KP2A_PublicParts_PropellerB_CCW_L', 'KP2A_PublicParts_PropellerB_CW_R']
    assert len(select_kp2a_components(names)) == 6
    with pytest.raises(ValueError): select_kp2a_components(names[:-1])
    with pytest.raises(ValueError): select_kp2a_components(names + [names[0]])
```

- [ ] **Step 2: 실패 확인.** `python -m pytest project_support/tests/visual_assets/test_kp2a_source_parts.py -q`에서 import 실패 또는 요구 동작 실패를 확인한다.
- [ ] **Step 3: 최소 구현.** 선별 함수는 이름의 `TiltRotor`, `TiltRotorCover`, `PropellerA`, `PropellerB`, `Motor`, `Gearbox`, `Inverter`를 사용하되 `Battery`를 거부한다. 필수 앞뒤 프로펠러 이름은 정확히 한 번씩 있어야 한다. 기존 exporter에는 선택 환경변수가 없을 때 기존 전체 추출 동작을 유지하는 선택 분기만 추가하고 도구 폴더를 Unreal Python import 경로에 넣는다.

```python
selected = (select_kp2a_components([c.get_name() for c in source.get_components_by_class(unreal.MeshComponent)])
            if os.environ.get('AERODT_EXPORT_KP2A_PARTS') == '1' else None)
if selected is not None and component.get_name() not in selected:
    continue
```

- [ ] **Step 4: 시험 및 원천 추출.** 단위 시험을 통과한 뒤 UE 5.5 commandlet에서 선택 추출을 `data/workspace/visual_assets/kp2a/`로만 수행한다. 감축률 0과 2048px 재질 베이크를 지정하고 외부 Content 파일 전후 해시를 확인한다. Unreal 실패 시에는 원본 FBX가 동일 부품·재질을 갖는지 검사하기 전까지 우회하지 않는다.

```powershell
$env:AERODT_EXPORT_KP2A_PARTS='1'
$env:AERODT_EXPORT_ASSET_PATH='/Game/KP2A/KP2A_Blueprint'
$env:AERODT_EXPORT_REDUCE_TO_PERCENT='0'
$env:AERODT_EXPORT_BAKE_SIZE='2048'
$env:AERODT_EXPORT_OUTPUT='D:\AeroDT\data\workspace\visual_assets\kp2a\source_detail.glb'
$dtam=(Resolve-Path '..\DTAMFramework').Path
$project=Join-Path $dtam 'VisualizationModule_Source\Unreal\Environments\DTAMVisualization\DTAMVisualization.uproject'
& 'C:\Program Files\Epic Games\UE_5.5\Engine\Binaries\Win64\UnrealEditor-Cmd.exe' $project '-ExecutePythonScript=D:\AeroDT\project_support\tools\visual_assets\export_unreal_asset_gltf.py' -unattended -nosplash -stdout
```

- [ ] **Step 5: 이 작업 파일만 커밋.** 원천 GLB와 외부 프로젝트는 커밋하지 않는다.

### Task 2: 원본 부품을 웹 모델의 노드 좌표에 정합

**Files:**
- Create: `project_support/tools/visual_assets/kp2a_part_alignment.py`
- Test: `project_support/tests/visual_assets/test_kp2a_part_alignment.py`

**Interfaces:**
- Consumes: 원본 추출 GLB, 획득 `model.glb`, 고정 입력 파생 GLB의 동일 이름 로터·붐 중심.
- Produces: `fit_similarity(source: ndarray, target: ndarray) -> tuple[ndarray, float]` 및 `replace_component_mesh(doc, name, high_detail_mesh, transform) -> None`.

- [ ] **Step 1: 실패 시험 작성.** 네 허브 대응점에 알려진 회전·평행이동·양의 배율을 적용하면 잔차가 0에 가까워야 한다. 좌우 반사 또는 최대 잔차 10 mm 초과는 거부한다. 없는 노드나 중복 노드도 거부한다.

```python
def test_alignment_rejects_reflection_and_displaced_hub():
    from kp2a_part_alignment import fit_similarity
    source = np.array([[1,0,-2],[1,.2,2],[-1,0,-2],[-1,.1,2]], float)
    fit, error = fit_similarity(source, source + [2,3,4])
    assert error < 1e-8 and np.linalg.det(fit[:3,:3]) > 0
    with pytest.raises(ValueError): fit_similarity(source, source * [-1,1,1])
    with pytest.raises(ValueError): fit_similarity(source, source + [[0,0,0],[0,0,0],[0,0,0],[0,.03,0]])
```

- [ ] **Step 2: 시험 실패를 확인한다.** `python -m pytest project_support/tests/visual_assets/test_kp2a_part_alignment.py -q`.
- [ ] **Step 3: SVD 기반 양의 similarity fit과 실제 메시 대체 구현.** 새 고해상도 블레이드와 모터 메시는 기존 `KP2_front_L/R` 하위의 해당 노드 이름과 피벗을 유지한 채 메시만 대체한다. 정렬은 네 허브로 구하고 원래 회전축·노멀·UV를 보존한다. UV 없는 부품은 텍스처를 참조하지 않는 PBR 재질로 처리한다.

```python
u, sigma, vt = np.linalg.svd((source-source.mean(0)).T @ (target-target.mean(0)))
rotation = vt.T @ u.T
if np.linalg.det(rotation) <= 0: raise ValueError('mirrored KP2A alignment')
scale = sigma.sum() / np.square(source-source.mean(0)).sum()
mapped_points = (source-source.mean(0)) @ rotation.T * scale + target.mean(0)
residual = np.max(np.linalg.norm(mapped_points-target, axis=1))
if residual > .01: raise ValueError(f'KP2A component mismatch: {residual:.4f} m')
```

- [ ] **Step 4: 합성 시험과 실제 4개 로터 축 검증.** 앞 로터는 0/90°에서 수직/전방 축, 뒤 로터는 두 각도 모두 수직 축이어야 한다. `node --test project_support/tests/web_live/browser/rotor_spin.test.mjs`를 실행한다.
- [ ] **Step 5: 코드와 시험만 커밋.** 생성 GLB 게시는 Task 6에서 한다.

### Task 3: 틸트 접합부와 가동 링크의 정밀 형상

**Files:**
- Create: `project_support/tools/visual_assets/kp2a_mechanical_detail.py`
- Test: `project_support/tests/visual_assets/test_kp2a_mechanical_detail.py`
- Add: `project_support/docs/adr/20260923_kp2a_visual_linkage_metadata.md` (신규 시각 자산 메타데이터 계약)

**Interfaces:**
- Consumes: Task 2의 정합한 파생 장면과 기존 앞 힌지 `KP2_front_L/R`.
- Produces: `add_mount_ring`, `add_motor_yoke`, `add_telescoping_link`로 만든 링·요크·냉각핀·체결부·하우징·피스톤 메시, 순수 계산 함수 `posed_link_endpoints(link, tilt_rad)`, 그리고 `flight_visual.rotors.tilt.links[]`의 고정점·이동점·피벗·노드명. 원본 블레이드를 가리는 고속용 반투명 원판에는 로터별 `blur_node`를 선언한다.

- [ ] **Step 1: 실패 시험 작성.** 좌우 앞 힌지 아래에 회전부가 있고 고정부는 힌지 밖에 있는지, 링크 두 끝이 0~90° 매 1°에서 5 mm 이내인지, rear node에는 링크가 없는지 확인한다.

```python
def test_linkage_continuity_every_degree(kp2a_links):
    for link in kp2a_links:
        for degrees in range(91):
            fixed, moving, rod_end = posed_link_endpoints(link, math.radians(degrees))
            assert np.linalg.norm(moving-rod_end) <= .005
            assert np.isfinite(fixed).all()
```

- [ ] **Step 2: 시험 실패를 확인한다.** `python -m pytest project_support/tests/visual_assets/test_kp2a_mechanical_detail.py -q`.
- [ ] **Step 3: 입체 부품을 만든다.** 기존 `split_rotor_nodes.py` accessor writer를 사용하여 단면 링, 두께가 있는 요크, 냉각핀 반복 형상, 핀·와셔, 고정 실린더와 가동 피스톤을 생성한다. 기구 배치는 원본 힌지 축과 붐 표면을 기준으로 하고, 참조 이미지의 치수는 사용하지 않는다.

```python
for side in ('L','R'):
    fixed = add_mount_ring(doc, side, pivot=hinge_pivot[side])
    moving = add_motor_yoke(doc, parent=f'KP2_front_{side}')
    add_telescoping_link(doc, side, fixed=fixed.anchor, moving=moving.anchor)
```

- [ ] **Step 4: ADR과 단위 시험을 완료한다.** `links[]`의 키, 단위(m), 축, 누락 노드 시 기본 동작을 ADR에 적고, `python -m pytest project_support/tests/visual_assets/test_kp2a_mechanical_detail.py -q`를 통과시킨다.
- [ ] **Step 5: 코드·시험·ADR만 커밋한다.**

### Task 4: RPM 연동, 고속 흐림과 링크 애니메이션

**Files:**
- Create: `digital_twin/visualization/web/rotor_linkage.js`
- Modify: `digital_twin/visualization/web/rotor_spin.js`
- Test: `project_support/tests/web_live/browser/rotor_spin.test.mjs`

**Interfaces:**
- Consumes: Task 3의 `rotors.tilt.links[]`, 기존 `rotor_radps`와 `tilt_deg`.
- Produces: `RotorLinkage.attach(model)` 및 `RotorLinkage.pose(tiltRadians)`, 시험용 순수 함수 `linkEndpoints(spec, tiltRadians)`. 기존 `RotorSpin.attach/advance/detach` 호출 계약은 그대로 유지한다.

- [ ] **Step 1: 실패 시험 작성.** 기존 시험 파일의 `asset('kp2a')`, `fakeModel`, GLB 노드 조회 헬퍼를 써서 `kp2aSpecWithLinks = asset('kp2a').flight_visual.rotors`와 `kp2aNodes`를 구성한다. 없는 링크 노드는 기존 회전을 막지 않고, 0/45/90°에서 링크 각도와 피스톤 신장이 결정론적이며, `rotor_radps`가 0·음수·NaN이면 회전 및 흐림이 0이다. 명시적으로 들어온 잘못된 RPM은 `ASSUMED_RADPS`로 대체하지 않는다. 값 자체가 누락된 계획 샘플만 기존 가정값 정책을 쓴다. 지연 프레임 뒤에는 현재 상한 `MAX_STEP_S`를 지킨다.

```js
test('KP2A visual link follows tilt without changing rotor phase',()=>{
  const spin=new RotorSpin(C,kp2aSpecWithLinks), model=fakeModel(kp2aNodes);
  spin.attach(model);spin.advance(0,0,Math.PI/4,false);
  assert.ok(linkEndpoints(kp2aSpecWithLinks.tilt.links[0],Math.PI/4).gap<=.005);
  assert.equal(spin.angle,0);
  spin.advance(1,0,Math.PI/4,false);
  assert.equal(spin.angle,0);
});
```

- [ ] **Step 2: 실패 확인.** `node --test project_support/tests/web_live/browser/rotor_spin.test.mjs`.
- [ ] **Step 3: 최소 구현.** 링크 위치는 매 프레임 누적 행렬이 아니라 GLB 원본 행렬과 그 프레임의 틸트 각도에서 다시 계산한다. 고정 앵커와 회전 앵커 사이에 실린더를 정렬하고 피스톤만 신장시킨다. 로터 부호는 기존 `turn`을 유지하며, 속도 입력은 기존 `visibleRate(rotor_radps, flying)`을 통과시킨다. `attach`에서 선언된 `blur_node`를 찾아 `this.blurNodes`에 보관한다. 고속 흐림 노드는 입력이 0이면 숨기고, 느릴 때 실제 블레이드를 가리지 않는다.

```js
const BLUR_ON_RADPS=20;
const rate=visibleRate(radiansPerSecond,flying);
this.linkage?.pose(tilt);
for(const blurNode of this.blurNodes)
  blurNode.show=Number.isFinite(radiansPerSecond)&&radiansPerSecond>BLUR_ON_RADPS&&rate>0;
```

- [ ] **Step 4: 단위 및 타 기체 회귀 시험.** 기존 Joby/AirTaxi/AMV/X-57 결과와 KP-2A 뒤 로터의 85° 정지·재시동 위상이 이전과 같아야 한다. `node --test project_support/tests/web_live/browser/rotor_spin.test.mjs`.
- [ ] **Step 5: 이 세 파일만 커밋.**

### Task 5: 외장, 재질, 문과 손잡이

**Files:**
- Create: `project_support/tools/visual_assets/kp2a_exterior_detail.py`
- Test: `project_support/tests/visual_assets/test_kp2a_exterior_detail.py`
- Update intentionally: `project_support/tests/integration/test_uam_cabin_assets.py` (KP-2A 획득 원본 불변과 의도된 파생 외장 변경을 분리)

**Interfaces:**
- Consumes: 현재 `Ground_door_left/right`, 객실·로고가 들어간 명시적 입력 파생 GLB.
- Produces: `add_inset_handle`, `add_door_seal`, `add_hinge_and_latch`로 도어 자식 노드인 프레임·실·손잡이·힌지, 동체 정비 패널, 부위별 glTF PBR 재질 및 2K 이하 질감 맵. 시험 파일의 `node`와 `descendant`는 GLB 노드 목록을 조회하는 로컬 헬퍼다.

- [ ] **Step 1: 실패 시험 작성.** 도어 양쪽에서 손잡이·실·창 테두리가 올바른 도어의 자손이고 열림 시 함께 움직여야 한다. 재질은 도장·복합재·금속·고무·유리로 분리된다. 획득 원본 SHA-256과 두 로고 PNG 바이트는 기준값과 일치한다.

```python
def test_kp2a_handles_are_children_of_their_doors(doc):
    for side in ('left','right'):
        door = node(doc, f'Ground_door_{side}')
        assert descendant(doc, door, f'KP2A_handle_{side}')
        assert descendant(doc, door, f'KP2A_door_seal_{side}')
```

- [ ] **Step 2: 실패 확인.** `python -m pytest project_support/tests/visual_assets/test_kp2a_exterior_detail.py -q`.
- [ ] **Step 3: 형상과 PBR 구현.** 문 틈과 프레임은 기존 도어 경계 안쪽으로 배치하고 손잡이는 매립형으로, 힌지와 래치는 열림 축에 맞춘다. 원본의 흰색·어두운 하부·푸른 표식을 유지하고 도장/고무/금속의 roughness를 분리한다. KADA·비범 텍스처와 UV는 복사만 하며 재생성하지 않는다.

```python
for side in ('left','right'):
    door = require_node(doc, f'Ground_door_{side}')
    add_inset_handle(doc, parent=door, side=side)
    add_door_seal(doc, parent=door, side=side)
    add_hinge_and_latch(doc, parent=door, side=side)
```

- [ ] **Step 4: 통합 시험.** `python -m pytest project_support/tests/visual_assets/test_kp2a_exterior_detail.py project_support/tests/integration/test_uam_cabin_assets.py -q`와 기존 표식 시험을 통과시킨다.
- [ ] **Step 5: 코드·시험만 커밋.**

### Task 6: 파생 GLB 게시와 브라우저 검증

**Files:**
- Create: `project_support/tools/visual_assets/build_kp2a_refined_visual.py`
- Create: `project_support/tests/visual_assets/test_kp2a_refined_visual.py`
- Update: `digital_twin/model_library/visual_assets/aircraft/civilian/kp2a/asset.json`의 `flight_visual` 기록 및 새 `kp2a_refined_model.glb`
- Update: `data/development_log/CURRENT.md`, `data/development_log/HISTORY.jsonl`

**Interfaces:**
- Consumes: 명시적 `--input` 객실 파생 GLB, Task 1의 원천 추출 GLB, Tasks 2·3·5의 제작 함수.
- Produces: `build_refined(input_path: Path, output_path: Path, expected_sha256: str) -> Path`, 내부 `add_refined_parts`, `validate_refined`, `write_metadata_atomically`, 새 `kp2a_refined_model.glb`, 검증된 해시와 `flight_visual.path` 갱신, 검증 증거.

- [ ] **Step 1: 실패 시험 작성.** 입력=출력, 입력 파일의 중도 해시 변화, 누락 로고, 누락 도어 노드, 재실행 시 중복 디테일은 모두 게시 전 실패한다. 실패하면 `asset.json`과 종전 flight GLB가 그대로여야 한다.

```python
def test_builder_does_not_publish_when_input_changes(tmp_path, fixture_kp2a):
    before = fixture_kp2a.metadata.read_bytes()
    with pytest.raises(ValueError, match='input changed'):
        build_refined(fixture_kp2a.input, fixture_kp2a.output, expected_sha256='0'*64)
    assert fixture_kp2a.metadata.read_bytes() == before
```

- [ ] **Step 2: 실패 확인.** `python -m pytest project_support/tests/visual_assets/test_kp2a_refined_visual.py -q`.
- [ ] **Step 3: 원자적 제작.** `--input`을 명시하고 시작·게시 직전 SHA-256을 비교한다. 작업공간 임시 출력에 조립하고 source·로고 해시, 4개 로터, 2개 틸트, 도어와 객실 노드, GLB validator 결과를 확인한 뒤 최종 GLB와 메타데이터를 교체한다. 소스 파생 GLB를 덮어쓰지 않는다.

```python
source_hash = sha256(input_path)
doc, binary = read_glb(input_path)
add_refined_parts(doc, binary, detail_glb)
if sha256(input_path) != source_hash: raise ValueError('input changed during build')
write_glb(temp_output, doc, binary)
validate_refined(temp_output)
os.replace(temp_output, output_path)
write_metadata_atomically(metadata_path, output_path)
```

- [ ] **Step 4: 자동 시험과 실제 화면.** 대상 통합/Node 시험 및 `node project_support/tools/visual_assets/validate_gltf.cjs`를 실행한다. Cesium에서 양쪽 측면·전후·하부, 문 열림/닫힘, RPM 0/저속/고속, 틸트 0/45/90°를 1280×720·1920×1080으로 캡처한다. 동일 다수 기체 장면의 변경 전후 프레임 시간과 GPU 메모리를 기록하고 타 기체의 변화가 없는지 확인한다. 실행 중인 사용자 탭을 새로고침하지 않는다.

```powershell
python -m pytest project_support/tests/visual_assets/test_kp2a_refined_visual.py project_support/tests/integration/test_visual_assets.py project_support/tests/integration/test_uam_cabin_assets.py -q
node --test project_support/tests/web_live/browser/rotor_spin.test.mjs project_support/tests/web_live/browser/flight_presentation.test.mjs
git diff --check -- project_support/tools/visual_assets digital_twin/model_library/visual_assets/aircraft/civilian/kp2a digital_twin/visualization/web project_support/tests
```

- [ ] **Step 5: 완료 기록과 범위 한정 커밋.** 실제 시험 명령·결과, 전후 크기/삼각형 수/프레임 시간, 화면 확인 여부와 미검증 위험을 개발 로그에 적는다. 타인 변경이 들어간 파일은 통째로 stage하지 말고 이 작업의 변경만 확인해서 커밋한다.
