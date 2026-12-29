# 버티포트의 건물, 터미널 실내, 데크 시설을 다시 만든다 (2026-12-29)

## 결정

1. **배치는 서버의 것 하나다.** 건물, 앞마당, 실내, 데크 시설은 모두 배치 기록에서 계산한다. 걷는 길, 게이트, 이착륙장, 탑승 순서는 바뀌지 않는다.
2. **모양이 있는 부품은 Blender에서 한 번 만들고 계산으로 놓는다.**

   | 대상 | 부품 | 놓는 곳 |
   |---|---|---|
   | 건물 외부(문, 캐노피, 멀리언, 식재, 관제실) | `blender/terminal_kit_parts.py` → `vertiport_kit_data.js` | `vertiport_building.js`, `vertiport_kit.js` |
   | 앞마당(보도, 승하차 차로, 옹벽, 계단, 유리 승강기) | 위와 같음 | `vertiport_forecourt.js` |
   | 터미널 실내(수속대, 검색대, 좌석, 카페) | `procedural/terminal_kit/` | `terminal_interior.js` |
   | 데크 시설(난간, 안전망, 매립등, 소화 설비, 표지, 충전기, 라운지) | `blender/facility_deck.py`, `procedural/vertiport_facilities/` | `vertiport_deck_kit.js` |

3. **그리기 명령은 늘리지 않는다.** 건물과 앞마당은 한 메시, 데크 시설도 한 메시, 실내는 불투명과 유리 두 개다.
4. **메시는 보이기 전에 다른 스레드에서 만든다.** `vertiport_mesh_ahead.js`가 1 km 앞에서 작업자(`vertiport_mesh_worker.js`)에 맡긴다. 그래픽 카드에는 꼭짓점 하나에 24바이트로 싣는다(`vertiport_solid.js`).
5. **라운지는 두 파일이다.** 데크 위에서는 `gate_lounge.glb`, 라이브러리에서는 승객이 앉은 `gate_lounge_party.glb`를 쓴다. 좌석에 앉는 일은 표시일 뿐 탑승 계획과 무관하다(`lounge_rest.js`).

## 알려진 점

- 산비탈에 붙은 VP010, VP034에는 앞 계단과 차로가 없고 VP007에는 차로가 없다. VP023은 산비탈이 차로 일부를 덮는다.
- `vertiport_kit_data.js`, `vertiport_street_data.js`는 생성 파일이다. 고칠 때는 `build_terminal_kit.py`를 쓴다.

## 확인

`tests/web_live/browser/vertiport*.test.mjs`, `terminal_interior.test.mjs`, `lounge_rest.test.mjs`, `tests/visual_assets/test_terminal_kit.py`, `tests/integration/test_facility_surfaces.py`
