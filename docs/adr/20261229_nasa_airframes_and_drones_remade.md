# NASA 기체, X-57, 드론의 외형을 Blender 부품으로 다시 만든다 (2026-12-29)

## 결정

1. **NASA 9종은 한 가지 길로 만든다.** 원래 형상을 단면으로 읽고(`fit_nasa_shapes.py`), 부품은 `blender/nasa_specs/<기체>.py`에서 만들고, 틸트와 로터의 자리는 `nasa_rigs.py`의 RIGS 한 곳에 적는다. 결과는 각 폴더의 `source/`에 두며 `build_nasa_aircraft.py`가 Blender 없이 같은 파일을 다시 만든다.
2. **조종면은 힌지선 둘레로 도는 노드다.** 쿼드로터 두 기종을 뺀 7종의 에일러론, 플래퍼론, 엘리베이터, 러더, V 꼬리 조종면과 덕트 출구 베인이 해당한다. 노드의 부모와 역할 배분은 `nasa_rigs.py`의 `surfaces`, 힌지 위치는 부품 파일이 정하고 `build_nasa_aircraft.py`가 `flight_visual.rotors.control_surfaces`에 적는다. 이 기체들의 비행 모델은 조종면 각을 내보내지 않으므로 X-57, 조비와 같이 자세 변화에서 구한 표시용 각을 쓴다(`control_surface_pose.js`). 작동 범위는 ±20도, 힌지선이 기운 수직 꼬리날개의 러더는 ±15도다. 원거리와 경량 모델의 조종면은 고정이다.
3. **Lift+Cruise의 양력 로터 8개는 순항에서 멈춘다.** 틸트 85도부터이고 값은 `rotors`와 `flight_visual.rotors`의 `stop_at_tilt_deg`다.
4. **틸트윙의 날개와 동체 사이 페어링은 `blender/nasa_fairing.py`가 만든다.** 날개가 도는 동안 닿지 않는 모양이다.
5. **X-57은 받은 `model.glb`를 그대로 두고** 비행용과 라이브러리용 파일만 새로 만든다(`build_x57_airframe.py`).
6. **바퀴가 있는 NASA 기체와 X-57의 착륙장치는 움직이는 노드다**(2026-12-30). 노드 배치와 기록은 `trailing_gear.py` 한 곳이 정하고 `gear_pose.js`가 움직인다. 주 착륙장치는 트레일링 암, 바퀴, 완충 스트럿 로드이고 앞 착륙장치는 피스톤과 포크, 토크 링크 2개, 바퀴, 조향축이다. 좌우 주 착륙장치는 움직임이 같아 한 노드로 묶으며 추가되는 드로우는 7개다. 모델은 하중이 없는 상태로 그린다. 압축량은 표시용 값으로 NASA 기체가 주기 중 30 mm, 최대 70 mm, X-57이 12 mm, 28 mm다. Side-by-Side는 스트럿이 없는 착륙 용골이라 바퀴 회전만 있고, 스키드식 쿼드로터 두 기종에는 움직이는 부분이 없다. 원거리와 경량 모델은 고정이다.
7. **드론은 부품 라이브러리 하나를 쓴다**(`blender/drone_kit_parts.py`, 재질 `drone_atlas/`). 제원과 로터의 자리는 `drone_multirotor_spec.py`와 고정익 쪽 규격 파일이 정하고 모양 파일은 그 값을 읽는다.

## 알려진 점

NASA 다중 틸트로터는 틸트 5도에서 35도 사이에 뒤쪽 블레이드의 회전면이 날개 뒷전을 지난다. 받은 형상의 로터 위치와 지름에서 나온 값이다.

## 확인

`tests/visual_assets/test_nasa_aircraft.py`, `test_x57_airframe.py`, `test_trailing_gear.py`, `test_fixedwing_drones.py`, `tests/web_live/browser/rotor_spin.test.mjs`
