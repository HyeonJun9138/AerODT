# 민항기 다섯 기종과 Global Hawk를 공개 제원으로 다시 만든다 (2026-12-29)

## 배경

- 실시간 항적은 모두 A320 모델 하나로 그린다. 나머지 네 기종과 Global Hawk는 라이브러리와 시네마에서 한 대씩 본다.
- 받아 쓰던 모델은 창과 문이 그림 한 장이었고, A380은 폭이 191 m로 실제의 2.4배였다. Global Hawk는 폭과 길이의 비가 2.03(실제 2.75)이고 기수가 +Z였다.

## 결정

1. 기종마다 숫자 한 벌(`airliner_types.py`)을 두고 형상(`blender/airliner_parts.py`)과 도색(`airliner_textures.py`)이 같은 값을 읽는다. Global Hawk도 같은 방식이다(`global_hawk_type.py`).
2. 전체 길이, 폭, 높이는 공개 제원이다. 그 사이의 선은 이 저장소에서 그린 것이다. 이전 모델의 형상과 그림은 쓰지 않으므로 출처 표시도 자체 제작으로 바꾼다.
3. A320은 파일이 둘이다. `model.glb`는 지도용으로 프리미티브 하나, 삼각형 8,785개다. `refined_model.glb`는 라이브러리와 시네마용이다. 실시간 항적은 선택한 기체도 `model.glb`로 그린다.
4. `asset.json`의 `library_first`가 있으면 라이브러리는 그 파일을 먼저 연다(`build_gallery_index.py`).
5. Blender 결과는 각 폴더의 `source/`에 둔다. `build_airliners.py`와 `build_global_hawk.py`는 Blender 없이 같은 파일을 다시 만든다.

## 확인

`tests/visual_assets/test_airliners.py`: 제원과 1 % 이내, A320 프리미티브 하나, 확장 없음, 기록과 파일의 일치, 다시 만든 파일의 일치.
A320 24대를 Cesium에 띄운 장면에서 한 프레임의 중앙값은 이전과 같다(세 번 모두 차이 없음).
