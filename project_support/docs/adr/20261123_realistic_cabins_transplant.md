# 다른 UAM 기체에 KP-2A 좌석과 조종석 옮겨 심기 (2026-11-23)

## 배경

사용자 요청(2026-11-23): "KP2만 사실적으로 되어 있지? 다른 비행체들은 실사 해 놓은 거 들고 와서 교체만 해 줘(의자, 계기 등)."

그때까지 실내 작업을 끝까지 한 기체는 KP-2A뿐이었다(`20261123_kp2a_cabin_finish.md`, `20261121_kp2a_cockpit_layout.md`).
AirTaxi, Joby S4, AMVLAB eVTOL, X-57은 공용 객실 키트(`build_uam_cabins.py`, `build_detailed_cabins.py`)를 그대로 쓰고 있었다:
상자 같은 좌석, 화면 세 장을 붙인 덩어리 계기판, 타원체 탑승자. 키트는 기체마다 좌석 단위 S 하나로 객실 전체 크기를 정하고,
KP-2A의 좌석 생성기(`kp2a_cabin_finish._seat`)도 그 단위로 그린다.

같은 날 다른 세션이 탑승자를 배역 인물로 바꾸는 공용 도구(`cabin_people.py`)를 만들어 AirTaxi에 먼저 넣었다.

## 결정

1. **새 단계 하나로 옮겨 심는다**(`project_support/tools/visual_assets/build_realistic_cabins.py`). 대상은 AirTaxi, Joby S4,
   AMVLAB eVTOL이다. 각 기체의 **현재** 비행 모델을 읽어 새 파일 `flight_<id>_cabin_model.glb`로 쓰고 asset.json의
   `flight_visual`이 그것을 가리키게 한다. 원래 파일은 남기고, 입력 사본을 `project_support/cockpit_work/realistic_cabins_20261123/originals/<id>/`에
   해시로 보관한다. 이미 옮긴 모델(`Cockpit_KP2A_transplant` 노드가 있는 것)에는 다시 적용하지 않는다. 기체의 객실 도구가
   모델을 다시 만들면 이 단계를 그 뒤에 다시 돌리고, 이어서 `aircraft_ground_footprint.py`를 돌린다(기록이 비행 모델 해시를 가진다).
2. **좌석**: 모든 좌석(조종석 포함)을 KP-2A의 성형 좌석으로 바꾼다. 그 기체의 좌석 단위로 그리므로 키트 좌석이 있던 자리에 그대로
   맞는다. 재질은 KP-2A 것이다(남색 가죽, 타공 인서트, 황갈색 파이핑, 무광 셸). 키트의 바닥·내장재 색도 KP-2A 객실 색으로 맞춘다.
3. **조종석**: KP-2A 조종석 묶음(`data/workspace/visual_assets/kp2a_cockpit/cockpit_only.glb`: 계기판과 화면 세 장, 글레어실드와
   모드 패널, 아래 패널, 콘솔과 조종간, 페달, 나침반)을 그대로 옮긴다.
   - 위치와 크기는 **조종사 눈**에서 잡는다. KP-2A 설계 눈(`build_kp2a_cockpit.EYE`)이 이 기체의 `cockpit.eye`로 가고, 배율은 좌석에서
     눈까지 높이의 비다. 그래서 화면은 눈이 보는 곳에, 페달은 이 기체 바닥에 놓인다. 처음에는 좌석 단위로 키웠는데, AMVLAB은 좌석에
     비해 눈이 높아서 화면이 글레어실드 밑으로 숨었다.
   - 객실이 계기판보다 좁으면 옆으로만 줄인다(배율: AirTaxi 1.66, 옆 1.44 / Joby 0.68, 옆 0.61 / AMVLAB 0.80, 옆 0.65).
   - KP-2A의 머리 위 패널은 옮기지 않는다. KP-2A는 천장 내장재에 매달려 있지만 이 기체들은 천장이 유리라서 공중에 떠 보였고,
     AMVLAB에서는 조종사 눈앞을 막았다.
   - 예전 계기판을 걷어 낸다. 키트 부품(`Cabin_dashboard`, `Cabin_dashboard_pedestal`, `Cabin_screen_*`, `Cabin_sidestic_base`,
     `Cabin_sidestick`)은 메시를 빼고, 객실 본체 메시(`detailed_cabin_20260923`)에 붙어 있던 계기판 삼각형은 조종석 좌석에서
     좌석 단위로 잰 상자(`OLD_DASH`) 안의 것을 지운다. KP-2A 조종석 도구가 자기 계기판을 걷어 낸 방식과 같다.
   - 조종석 기록의 화면(`cockpit.screens`)과 조종간(`cockpit.controls`)을 같이 옮긴다. 화면은 새 계기판 위에 그려진다.
     옮기기 전 키트 화면은 `cockpit.cockpit_module.transplant.kit_screens`에 남긴다. 키트 생성기가 화면 위치로 자기 계기판을 만들기
     때문이다(`build_detailed_cabins.kit_screens`). 지운 상자는 `transplant.old_dash_box`에 남긴다.
4. **탑승자는 이 단계가 하지 않는다.** `cabin_people.py`(다른 세션)가 맡는다. 이 좌석의 방석 높이는 좌석 단위의 0.62배이다
   (`flight_visual.realistic_cabin.seat_top_units`, KP-2A의 `kp2a_cabin_people.seat_top`과 같은 규칙).
5. **X-57은 하지 않는다.** 키트가 동체보다 두 배 큰 좌석 단위로 깔려 있다. 조종석 좌석 위 천장 높이가 좌석 단위 1.5로, 다른 기체의
   약 3에 비해 절반이다. 그래서 지금도 키트 좌석이 캐노피 밖으로 나와 있고, 부품만 바꾸면 더 나온다. 객실 배치를 다시 잡는 일이
   먼저다. 또 X-57은 NASA 모델이라 앞선 객실 작업(`build_premium_cabins.py`)에서도 손대지 않았다.
6. **굽은 일광은 옮기지 않는다.** KP-2A 실내의 구운 빛(`kp2a_interior_finish.py`)은 KP-2A 유리에 맞춘 것이다.

## 바뀐 형식

- asset.json `flight_visual.path`(새 파일), `flight_visual.realistic_cabin`(도구, 판, 입력 해시, 좌석 목록, 방석 높이),
  `cockpit.screens`, `cockpit.controls`, `cockpit.cockpit_module`(`transplant` 포함), `cockpit.ground_door.ground_footprint`(다시 계산).
- `build_detailed_cabins.py`: `kit_screens(meta)`. 옮겨 심지 않은 기체는 전과 같다.

## 검증

- `test_realistic_cabins.py`: 기록과 파일 일치, 좌석이 KP-2A 좌석, 예전 계기판 부품 없음, 지운 상자 안 삼각형 없음, 설계 눈에서 각
  화면 가운데가 가려지지 않음, 다시 돌려도 두 번 옮기지 않음, X-57과 KP-2A는 대상이 아님.
- `test_detailed_cabin_assets.py`: 옮겨 심은 기체는 기록된 상자로 예전 계기판을 빼고 확인한다.
- 대시보드(헤드리스 Edge, 확인용 서버 18850)에서 조종석·객실을 찍었다. 실시간 PFD·NAV·시스템 화면이 새 계기판 위에 뜬다.
  `data/workspace/logs/runs/20261123T160000Z-realistic-cabins/compare_before_after.png`.

## 남은 것

- X-57 객실 다시 배치.
- Joby·AMVLAB 탑승자를 배역 인물로 바꾸기(`cabin_people.py`, 다른 세션). 바꾼 뒤 이 단계를 다시 돌린다.
- NASA 기체(`nasa_*`)는 비행 모델이 없어 대상이 아니다.
