# KP-2A, KP2A-SKID, KP-2C 외형 재제작: Blender 부품 (2026-12-29)

## 배경

2026-12-29에 사용자가 관절, 틸트부, 로터, 조종면, 붐을 공학적인 관점에서 Blender로 다시 만들어 달라고 요청했다.
수집 모델의 외판은 삼각형이 적었다(박스 윙 전체가 488개). 날개 모서리는 각졌고, 붐과 날개가 만나는 자리와 힌지 틈은 비어 있었으며, KP-2C의 동체에는 틈이 있었다.

## 결정

1. **모양은 그대로, 외판만 새로 뜬다.** 날개 단면, 붐 단면, 동체를 수집 모델에서 읽어 맞춘다(`blender/kp2a_skins.py`). 스팬 7.351877(표시 10.0 m), 로터, 힌지, 문, 표식의 자리는 바뀌지 않는다.
2. **부품은 Blender에서 만들어 자산 폴더의 `source/parts.glb`에 둔다.** 기록(`asset.json`)에 해시가 있어 Blender 없이도 같은 모델이 만들어진다. 노드 이름 `<붙을 노드>__<부품>`이 자리를 정한다.

   | 자산 | 만드는 파일 | 넣는 파일 | 내용 |
   |---|---|---|---|
   | KP-2A | `blender/kp2a_parts.py`, `kp2a_fittings.py` | `kp2a_remodel.py` | 박스 윙과 둥근 모서리, 힌지 코브와 조종면, 붐, 동체 외판, 붐과 날개의 필렛, 틸트부와 후방 모터 받침 페어링, 조종면 혼과 작동기 덮개, 날개 끝 등, 착륙장치 뿌리 |
   | KP2A-SKID | `blender/kp2a_skid_parts.py` (치수 `kp2a_skid_gear.py`) | `build_kp2a_skid_visual.py` | 한 줄로 이어진 가로 관, 배면 페어링, 다리 덮개, 볼트 체결 새들, 마모판, 정비 발판 |
   | KP-2C | `blender/kp2c_parts.py` | `build_civilian_airframes.py --vdt-rig`, `kp2c_details.py` | 틈 없는 동체와 꼬리 캡, 박스 윙, 조종면, 붐 새들, 착륙장치, 나무 프로펠러 |

3. **보이지 않는 것은 뺀다.** 카울과 후방 드럼 안의 모터, 감속기, 인버터 12개는 메시를 지우고 노드만 남긴다(148,252 삼각형).
4. **SKID의 가로 관은 배 아래에서 이어진다.** 지지대 자리(x 1.52, 0.08)와 스키드 궤도는 그대로여서 KADA 운반대가 맞는다.
5. **KP-2C는 시험기의 제작 방식을 지킨다.** 탄소 각관 붐, 노출 모터, 나무 2엽 프로펠러, 직결 틸트 서보는 그대로다. DroneSim이 쓰는 `model.glb`는 바꾸지 않는다.

## 다시 만들기

`tools/visual_assets/build_kp2_fleet.py <단계 폴더> stage parts refined cockpit skid prime module finish compact kp2c` 다음에 `publish`를 실행한다. `parts`를 빼면 저장된 부품을 쓴다. 조종석이나 객실만 바뀌어도 `refined`부터 다시 돌려야 KP-2A와 SKID의 해시가 맞는다.

`module`은 공용 조종석 모듈(`fit_kp2a_cockpit.py`)을 넣는 단계다. 발밑 마감재의 옆 레일이 동체 외판 밖으로 나오던 것은 이 단계에서 외판 안쪽 8 mm로 맞춘다.

## 검사

- `tests/visual_assets/test_kp2_exterior_remodel.py`: 부품 해시, 스팬, 모서리, SKID 새들과 마모판, KP-2C 타이어와 붐 새들
- `tests/visual_assets/test_kp2_finish.py`: KP-2C 동체와 날개의 닫힘, 매끄러움, 조종면 20도 간섭
- 틸트 0, 15, 30, 45, 60, 75, 90도에서 회전부와 고정부의 접촉을 재제작 전과 비교했고 수가 같았다(새 부품이 더한 접촉 없음).
