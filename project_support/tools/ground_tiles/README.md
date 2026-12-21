# 지면 타일 도구 (ground_tiles)

> 2026-12-17 사용자 결정: 드론 시뮬레이터는 브이월드 사진 바닥과 브이월드 건물을 쓰고, 그 사이에 AeroDT 3D 나무를 세운다(`ground_trees` 켜짐). `ground_fit`은 `building_fit.py --trees-only`로 만든 판이라 브이월드 광장 모델 속 나무만 숨기고 건물은 옮기지 않는다. 자체 바닥 타일(`ground_tiles`)과 건물까지 내리는 판(`ground_fit/gwanghwamun_square_buildings`)은 `parked`에 보관돼 있다. 다시 켜려면 `parked`의 항목을 `places`로 옮긴다.

장소의 지면을 사진 대신 AeroDT가 직접 그린다. OSM을 규칙으로 읽고 항공사진과 대조해 **지면 DB**를 만들고, 그 DB로 Web Mercator 타일을 그려 드론 시뮬레이터에 붙인다. 첫 장소는 드론 시뮬레이터의 광화문광장(2026-12-17). AI 모델 설계(학습은 아직)는 바탕화면 `2_프로젝트/AerODT_지면인식AI/00_방법론`.

## 드론과 AAM 운항 지도의 3D 구조물

드론, AAM 운항, 기체 카메라, 모니터링의 3D 지도에서 `ground_trees.js`의 `GroundPlaces`가 같은 목록을 읽는다. `digital_twin/model_library/visual_assets/environment` 아래 `ground_structures/index.json`은 구조물, `ground_trees/index.json`은 수목 목록이다. 각 항목에 `center`를 경도·위도 순으로, `version`을 모델과 변환 행렬이 바뀔 때 갱신한다. 같은 조사 원점에 여러 구조물을 등록할 수 있다.

- 구조물은 카메라에서 4.8 km 이내의 묶음을 미리 읽는다. 단일 GLB는 타일의 위치·방향 변환을 적용해 바로 올린다. 수목은 인접 조사 범위가 겹쳐 1.55 km 안의 한 곳을 선택한다. 드론 출발지 자료는 멀어져도 유지할 수 있다.
- 저장소 루트에서 NumPy와 Pillow가 있는 Python으로 아래 명령을 실행한다. 두 도구 모두 외부 다운로드 없이 모델과 색인까지 만든다. 위치·지면 높이는 비행 장소 파일, 재구성 근거는 각 묶음의 `structures.json`에서 확인한다.

```powershell
python -I project_support/tools/ground_tiles/peace_gate.py
python -I project_support/tools/ground_tiles/flight_landmarks.py
```

세계평화의 문, 광화문, 세빛섬은 `digital_twin/model_library`의 형상 치수를 드론 충돌 검사와 공유한다. 문 아래 통로와 건물 가장자리는 사진으로 추정한 단면을 사용한다. 일반 건물은 등록 외곽선과 높이를 사용한다. AAM 운항과 공유하는 범위는 3D 지도다.

## 순서

| 단계 | 도구 | 하는 일 |
|---|---|---|
| 1 | `osm_extract.py` | 한국 OSM(pbf)에서 장소 둘레의 선, 면, 점을 뽑는다 (전국 한 번 읽기 약 4분) |
| 2 | `ground_db.py` | 지면 DB: 차도(차로 수와 폭, 교차로 모서리 3 m), 교통섬, 인도(OSM, 도로 태그, 블록 앞 7 m), 광장, 길, 주차장, 잔디, 화단, 숲, 모래, 물, 건물 터, 노면 표시(중앙선, 차선, 교차로 앞 실선, 버스 차선, 횡단보도, 진입 쪽 정지선, 직진 화살표), 바퀴 자국, 보수 자국, 맨홀, 빗물받이 |
| 3 | `photo_mosaic.py` | 대조용 항공사진: 국토지리정보원 정사영상(저장본) 또는 브이월드(개발 서버 중계, `--cookies`). 받은 브이월드 타일은 `data/workspace/imagery/vworld_z19_cache`에 둔다 |
| 4 | `calibrate_colors.py` | DB의 분류마다 사진의 실제 색(그늘 뺀 밝은 70%) |
| 5 | `detect_canopy.py` | 사진에서 나무 수관 찾기: 차도 회색으로 색 맞춤, 초록 지수, 파랑/초록 0.90 미만(초록 지붕 거름), 건물 터 3 m와 잔디 제외. OSM 나무에 수관이 없으면 크기대로 원 |
| 6 | `export_db.py` | DB 전체를 GeoJSON(WGS84)과 요약 `db.json`으로 |
| 7 | `render_ground.py` | 가장 고운 단계 z21(약 6 cm)을 재질로 직접 그리고, z20부터 z15까지는 줄여 만든다. 가장자리 120 m는 아래 사진으로 녹아든다 |
| 8 | `finish_tiles.py` | 빈 주소에 투명 타일, 장소 목록 `index.json` |

확인용: `overlay_check.py`(OSM을 사진 위에), `preview_db.py`(DB를 색으로, 사진 위에), `tiles_mosaic.py`(그린 타일 잇기).

## 광화문광장을 다시 만들기

```
python -I osm_extract.py <south-korea.osm.pbf> 126.9590 37.5600 126.9946 37.5870 osm_gwanghwamun.json
python -I ground_db.py osm_gwanghwamun.json <DB 폴더> --origin 126.9768 37.5735 --half 900
python -I photo_mosaic.py 126.9655 37.5645 126.9881 37.5825 19 vworld_area_z19.png --source vworld --cookies <쿠키 파일>
python -I detect_canopy.py <DB 폴더>/ground_local.pkl vworld_area_z19.png
python -I export_db.py <DB 폴더>/ground_local.pkl
python -I render_ground.py <DB 폴더>/ground_local.pkl <임시 폴더>/gwanghwamun_square --place gwanghwamun_square --workers 8 --quality 86
python -I finish_tiles.py <임시 폴더>/gwanghwamun_square
(임시 폴더의 gwanghwamun_square를 digital_twin/model_library/visual_assets/environment/ground_tiles/ 아래 것과 바꾸고)
python -I finish_tiles.py digital_twin/model_library/visual_assets/environment/ground_tiles/gwanghwamun_square
```

- 파이썬은 anaconda(`shapely`, `rasterio`, `scipy`, `skimage`), osmium은 `PYTHONPATH=project_support/environment/road_extract`.
- DB 폴더: `<ground_db>/gwanghwamun_square`.
- 개발 서버는 로그인부터 묻는다. 쿠키는 `curl -c <파일> -X POST -H "Origin: <서버>" <서버>/account/developer`로 만든다(이 컴퓨터의 개발 서버만).
- 임시 폴더에 그린 뒤 바꾸는 까닭: 그리는 동안(약 16분) 앱이 반쯤 바뀐 타일을 읽지 않게.
- 일부만 빨리 보기: `--only x0,y0,x1,y1`(원점 기준 미터)은 그 칸의 z21 타일만 그린다.

## 결과 (2026-12-17 판)

- 단계 z15부터 z21까지. z21 타일 14,161장(약 6 cm), 전체 19,029장, 120.5 MB(z21 98.3 MB는 webp 품질 86, z20 16.6 MB와 그 아래는 84). 그리는 데 z21 790초, 줄여 만들기 165초, 모두 약 16분(작업자 8개, 타일 하나 평균 0.4초).
- 나무는 `trees3d.json` 3,463그루(2026-12-17 03:01 판)를 썼다.
- 버전은 DB, `render_ground.py`, `materials.py`, `places/<장소>.json`, `trees3d.json`의 해시. 버전이 바뀌면 지도는 새 타일을 받는다.

## 재질 (`materials.py`)

모든 재질은 동쪽, 북쪽 미터의 함수라 타일 사이에 이음매가 없다. 사진 질감은 저장소에 있는 CC0 사진(`digital_twin/model_library/visual_assets/environment/urban_photography/attribution.md`)의 밝기만 쓰고, 크기와 각도를 달리한 두 겹으로 깔아 눈에 보이는 반복이 없게 했다. 색은 정사영상에서 읽은 값을 같은 밝기의 회색 쪽으로 3분의 2 옮긴 것(사진의 초록 기 덜기, 녹지는 제 색)을 기준으로 맞췄다.

| 바닥 | 그리는 방법 | 출처 |
|---|---|---|
| 차도 아스팔트 | 골재 알갱이, 도로(OSM 길)마다 다른 포장 시기(새 것은 검고 오래된 것은 돌 색이 드러남), 교차로는 한 덩어리로 따로 포장, 기름 자국 | `road_detail.webp`(Poly Haven Asphalt 04) 밝기, 시기와 얼룩은 규칙 |
| 차로 마모 | 차로 가운데의 어두운 기름 띠, 바퀴 길은 조금 밝게. 교차로 안에서는 흐려짐 | 도로 선과 차로 수, 차로 폭 |
| 균열과 보수 | 가로 균열(대부분 실링), 차선 이음매를 따라 끊어지는 세로 균열, 실링한 경계의 사각 보수 자국(DB), 도로를 가로지르는 굴착 복구 띠 | 규칙(오래된 도로일수록 많음) |
| 노면 표시 | 골재가 밀어 올려 깨진 도료, 날카로운 경계, 바퀴 길과 교차로 가까이에서 더 닳고 더러움 | DB 노면 표시 |
| 연석 | 차도가 인도, 광장, 보행 면, 교통섬과 만나는 모든 가장자리에 30 cm 화강석, 1 m마다 이음매. 차도 쪽 35 cm는 때 낀 측구 | 차도 면 |
| 인도 | 간선도로 가장자리에서 12 m 안은 30 × 60 cm 화강석 반장 엇갈림, 나머지는 20 cm 콘크리트 블록. 거리 방향으로 깔고, 블록마다 색 차이, 줄눈의 때, 껌 자국 | 규칙 |
| 점자블록 | 횡단보도 끝마다 연석 뒤 30 cm부터 횡단보도 폭 전체에 노란 점형블록 두 줄(60 cm), 그 뒤로 선형블록 1.8 m | 횡단보도 줄무늬에서 계산 |
| 광장 판석 | 광화문광장은 90 × 90 cm 화강석을 광장 축에 맞춰 깔고, 옛 구간은 크기가 다른 동그라미 새김, 서쪽 새 구간은 민무늬. 그 밖의 광장은 60 cm 판석 | 규칙, 경계는 아래 |
| 화단 | 바크 멀칭과 흙 위에 지피식물 덩어리, 포장과 만나는 가장자리에 25 cm 다듬은 돌 | `soil_detail.webp`(Forest Floor), `ground_grain.webp` 잔디 채널 |
| 잔디 | 잔디 사진 질감, 잔디밭 긴 방향의 깎은 줄무늬, 마른 곳과 맨땅 조금 | `ground_grain.webp`(Leafy Grass) |
| 숲 | 관목과 낙엽 | 화단과 같은 방법, 더 빽빽하게 |
| 궁궐 마당 | 마사토 다짐: 고운 알갱이, 흩어진 자갈, 밟힌 자리 | `soil_detail.webp` 밝기를 약하게, 규칙 |
| 삼도 | 다듬은 화강석을 길을 가로질러 줄마다 다른 길이로, 가운데 어도는 긴 경계석 두 줄 사이 | `places/gwanghwamun_square.json`의 OSM id |
| 월대 | 밝은 흙다짐 면, 가운데 7 m 어도의 경계석 두 줄, 둘레 돌난간과 기둥 | 같은 파일 |
| 광화문 앞 마당 | 월대와 같은 밝은 흙다짐(사진의 색) | 같은 파일 |
| 그 밖의 궁궐 보행 면 | 박석: 불규칙한 얇은 화강석, 황토 얼룩, 넓은 줄눈의 흙과 이끼 | 규칙 |
| 궁궐 안의 길(OSM 길 선) | 따로 포장하지 않고 마사토 | 규칙 |
| 물 | 광장에 걸친 물(바닥분수)은 판석 위의 얇은 물, 그 밖은 연못 | DB 물 |
| 마당, 빈 터 | 3.6 m마다 줄눈 있는 콘크리트, 얼룩 | 규칙 |
| 맨홀, 빗물받이 | 무늬 있는 주철 뚜껑과 테, 홈 있는 덮개 | DB |

## 나무

- 수관은 더 그리지 않는다(나무는 3D로 선다). DB 폴더에 `trees3d.json`(나무마다 `east_m`, `north_m`, `crown_m` 지름, `height_m`)이 있으면 그 자리, 없으면 DB의 나무 층을 쓴다.
- 나무마다 북북동으로 비낀 부드러운 그늘(높이 9 m 나무에서 동 1.2 m, 북 3.6 m, 높이에 비례). 잎 사이로 빛이 새는 얼룩을 넣었다.
- 나무 밑: 인도와 교통섬에 선 나무는 1.4 m 주철 보호 덮개(테, 홈 고리, 가운데 흙), 광장과 보행 면에 선 나무는 돌테 두른 둥근 식재 구덩이, 화단과 잔디에 선 나무는 그 바닥 그대로.

## 장소별 설정 (`places/<장소>.json`)

- `special`: OSM id마다 특별한 바닥. 광화문광장은 삼도(`osm:way/446674618`), 월대(`osm:way/1350696284`), 광화문 앞 흙다짐 마당(`osm:way/446672454`).
- `square`: 광장 relation과 옛 구간 경계선. 이 선의 동쪽이 2009년 광장(동그라미 새김 판석), 서쪽이 2022년에 서쪽 차도를 없애고 넓힌 새 구간(민무늬 판석).
- 경계선을 정한 방법: 정사영상에서 동쪽 차도 연석이 y=-45 m에서 x=18.7 m. 옛 광장 폭 34 m만큼 서쪽인 x=-15.3 m를 지나고, 세종대로 방향(OSM 세종대로 선, 북쪽으로 갈수록 서쪽으로 약 1.2도)을 따른다. y=-45 m 근처의 사진에서 판석의 세로 줄무늬가 끝나고 새 숲 화단이 시작하는 자리와 맞는다.

## 앱 쪽

- `digital_twin/visualization/web/ground_tiles.js`: `ground_tiles/index.json`에 올라 있는 장소만 manifest를 읽어 타일 공급자를 만든다. 가장 고운 단계는 manifest의 `maximum_level`(지금 21)을 그대로 쓰고, 22까지 받는다.
- Cesium은 지형 타일 단계보다 한 단계 고운 사진 단계를 고르므로, z21은 카메라에서 대략 30 m 안의 바닥에 쓰이고 그보다 먼 곳은 z20 이하가 쓰인다.
- `drone_sky.js`의 `open(..., {place})`가 사진 위(층 2)에 붙인다. `drone_scene.js`가 `site.id`를 넘긴다.
- 타일은 `/visual-assets/environment/ground_tiles/<장소>/{z}/{x}/{y}.webp` 정적 파일이라 서버를 다시 띄우지 않아도 된다.
- 시험: `project_support/tests/web_live/browser/ground_tiles.test.mjs`.

## 시험 그림과 도구

`data/workspace/logs/runs/20261217-ground-trees/material_trials/`: 재질을 맞춘 기록. `tools/trial.py`(한 칸을 z21로 그려 사진 옆에), `tools/photo_crop.py`(사진을 원점 기준 미터로 자르기), `tools/live_crop.py`(그린 타일을 같은 칸으로), `tools/colors.py`(색 비교), `before/`(바꾸기 전 z20), `v*_*_triptych.png`(전, 후, 사진). 바꾸기 전 타일은 `old_live_tiles/`.

## 알려진 한계

- DB의 차도 경계가 사진과 몇 m 어긋나는 곳이 있다(세종대로 서쪽 끝, 광장 동쪽의 버스 정차 칸). 재질은 DB를 따른다.
- 역사물길(광장 안 212 m 물길)은 DB에 없어 그리지 않았다. 사진에서는 y=-235 m 북쪽으로 x=-6 m 근처에 보인다.
- 양방향이 따로 그려진 도로의 노란 중앙선은 DB의 한계를 그대로 따른다.

## 건물 바닥 맞춤과 3D 나무 (2026-12-17)

브이월드 사진 건물은 지도에서 한 값(장소의 지오이드 + 3 m)으로 올려 그리는데, 그 밑의 땅(FABDEM)은 브이월드 자체 땅과 1~2 m씩 달라 광화문 둘레 건물 1,161채가 중간값 1.9 m 떠 있었다. 건물마다 내려야 할 값을 그림 한 장에 담아 건물 셰이더가 꼭짓점을 옮긴다. 같은 그림이 브이월드 광장 모델 속 나무 자리를 표시해 그 나무는 그리지 않고, AeroDT 3D 나무가 그 자리에 선다.

| 단계 | 도구 | 하는 일 |
|---|---|---|
| 1 | `capture_vworld_tiles.mjs` | 로컬 개발 서버의 드론 시뮬레이터로 장소를 날며 지도가 불러오는 브이월드 건물 타일(b3dm)을 그대로 저장 |
| 2 | `vworld_tiles.py` | 저장한 타일을 읽어 지물마다 이름, 외곽(볼록 껍질), 가장 낮은 점과 높은 점 |
| 3 | `building_fit.py` | 건물마다 내릴 값(빨강), 브이월드 나무 수관 자리(초록), 그려진 땅 높이(파랑)를 `ground_fit/<장소>/fit.png`와 `fit.json`에. 광장 모델 속 나무 50그루의 위치, 수관, 높이를 DB의 `vworld_trees.json`에 |
| 4 | `tree_db.py` | 나무 기록 `trees3d.json`과 GeoJSON: 브이월드 3D 나무(잰 높이), OSM 나무, 사진 수관. 세종대로 인도는 은행나무, 다른 가로수는 느티나무와 둥근 활엽수, 사진에서 어둡고 푸른 수관은 소나무, 작은 수관은 꽃나무. 높이를 재지 않은 나무는 수종별 수관 폭 비례로 추정. 그려진 땅 높이도 함께 |
| 5 | `make_trees.py` | 수종 다섯(느티나무, 둥근 활엽수, 은행나무, 소나무, 작은 꽃나무) × 비율 셋의 나무를 규칙으로 키운다: 수관 모양 안에서 가지가 자라는 방식(space colonization), 파이프 모델 굵기, 잎은 직접 그린 가지 잎 카드(작은 잎, 큰 잎, 은행잎, 솔잎)와 수관 안쪽 덩어리. 껍질은 Poly Haven CC0 Tree Small 02 사진. 가까움, 중간, 멂 세 단계 |
| 6 | `tree_tiles.py`, `tree_glb.py` | 3D Tiles: 450 m 칸은 멂, 225 m 칸은 중간, 112 m 칸은 가까움 단계. 나무 모양은 공용 `kit_*.bin` 하나, 타일에는 나무마다 위치, 방향, 크기만(EXT_mesh_gpu_instancing). 자식 칸의 변환은 부모 칸 기준 |

```
node capture_vworld_tiles.mjs http://localhost:<내 포트> <작업 폴더>/vworld gwanghwamun_square
python -I building_fit.py <작업 폴더>/vworld/b3dm <DB 폴더> digital_twin/model_library/visual_assets/environment/ground_fit/gwanghwamun_square
python -I tree_db.py <DB 폴더> vworld_area_z19.png            (PYTHONPATH=C:/AeroDT)
python -I make_trees.py <작업 폴더>/kit
python -I tree_tiles.py <DB 폴더> <작업 폴더>/kit digital_twin/model_library/visual_assets/environment/ground_trees/gwanghwamun_square
```

- 앱: `ground_fit.js`(드론 건물 셰이더의 꼭짓점 이동과 브이월드 나무 숨김, `drone_buildings.js`), `ground_trees.js`(장소 나무 타일셋, `drone_sky.js`가 뷰마다 붙임). 둘 다 정적 파일이라 서버 재시작이 필요 없다.
- 나무 기록이 바뀌면 바닥 타일의 나무 그늘과 덮개 자리도 바뀌므로 `render_ground.py`를 다시 돌린다.
- 시험: `project_support/tests/web_live/browser/ground_trees.test.mjs`.

## 새로 생긴 구조물 (2026-12-17)

브이월드 건물과 사진보다 나중에 생긴 것은 `structures.py`가 장소 명세(`places/<장소>_structures.json`)로 모델을 만들어 `ground_structures/<장소>`에 3D Tiles로 둔다(앱은 `ground_trees.js`의 `loadGroundStructures`, `drone_sky.js`가 나무와 함께 붙임). 명세 항목: `building`, `box`(외곽 압출, 파사드 질감), `pillars`(기둥 열), `ribs`(측면 단면을 두께만큼 뽑은 돌보 열), `slab`(바닥, 지붕). 모두 그려진 땅의 가장 낮은 높이에 선다.

광화문광장: 감사의 빛 23(2026-05), 의정부지 유적전시관(2026-10). 출처와 추정은 명세 파일의 `sources`, `source`에 있다. 바뀐 자리는 지면 DB의 `clear_zones.json`에 적으면 `tree_db.py`가 그 안의 나무를 빼고 `building_fit.py`가 그 안의 브이월드 지물을 숨긴다.

```
python -I structures.py places/gwanghwamun_square_structures.json <DB 폴더> digital_twin/model_library/visual_assets/environment/ground_structures/gwanghwamun_square
```

## 다른 장소의 나무 (2026-12-17)

사용자 요청("다른 장소에도 나무 깔아줘, 대략 보고")으로 드론 시뮬레이터의 나머지 열 곳(광나루, 여의도, 반포, 노들섬, 잠실, 올림픽공원, 남산 백범광장, 서울광장, DDP, 하늘공원)에도 같은 3D 나무를 세웠다. 광화문처럼 사람이 하나하나 맞춘 것이 아니라 사진과 OSM을 규칙으로 읽은 대략판이다.

| 단계 | 도구 | 광화문과 다른 점 |
|---|---|---|
| 1 | `osm_extract.py --many <장소 목록> <폴더>` | 전국 pbf 한 번 읽기로 여러 장소(약 11분) |
| 2 | `ground_db.py` | 원점은 이륙장, 반경은 비행 범위 + 200 m(600~1000 m) |
| 3 | `photo_mosaic.py ... 18` | 브이월드 z18(약 0.47 m). z19는 장소 하나에 사진이 1억 화소를 넘는다 |
| 4 | `detect_canopy.py --parks --spacing 8` | 잔디와 숲 위의 수관도 잡는다(초록이면서 그 사진 잔디보다 어두운 곳, 밝기 한계 80~95). 한 그루로 보기에 너무 넓은 수관(가장자리에서 6 m 넘게 들어가거나 600 m² 넘음)은 숲으로 보고 8 m 간격 흔든 격자로 나무를 채워 `forest` 표시. 숲에 둘러싸인 풀밭(하늘공원 정상)을 메우지 않게 40 m² 넘는 구멍은 그대로 둔다 |
| 5 | `capture_vworld_tiles.mjs`, `building_fit.py --trees-only` | 브이월드 광장 모델 속 나무가 있는 장소만 `ground_fit`에 올린다. 2026-12-17 열 곳을 모두 날며 건물 타일을 저장해 보니 광장 모델 나무는 광화문광장에만 있었다(서울광장 둘레에서 잡힌 51그루는 800 m 북쪽 광화문 모델이라 서울광장의 나무 범위 밖). 그림 밖의 나무는 숨길 수 없으므로 기록하지 않는다 |
| 6 | `tree_db.py` | 거리마다 한 수종(은행나무 4, 버즘나무류 3, 느티나무 3의 비율로 길 이름에서 정함, 세종대로는 은행나무). 소나무는 그 장소 수관 중 가장 어두운 4분의 1이면서 푸른 쪽. 이륙장 20 m 안에는 나무를 세우지 않는다 |
| 7 | `park_fill.py` | (같은 날 사용자: 공원, 덤불이 황무지처럼 비어 어색하니 실제 같지 않아도 채울 것) 공원, 풀밭, 숲(OSM grass, planting, wood) 중 나무가 서지 않은 빈 땅을 사진으로 셋으로 나눠 채운다. 매끈한 잔디는 26 m마다 작은 나무와 관목 3~6그루 섬, 수관 없는 짙은 초록과 나무를 못 찾은 숲은 3.6 m마다 관목(열에 하나는 작은 나무), 나머지 풀밭은 키 큰 풀 덤불을 8 m 크기 무리로 짙고 옅게(평균 2.3 m에 하나, 사진 색으로 초록, 연두, 억새, 물가 15 m 안은 갈대) 깔고 22 m마다 관목 섬. 길, 포장, 밝은 맨땅, 경기장, 놀이터, 광장, 주차장, 물, 기존 수관, `clear_zones.json`, 이륙장 30 m 안은 비운다. `trees3d.json`에 `source` "fill"로 더한다(다시 돌리면 바꿔 씀) |
| 8 | `tree_tiles.py` | 나무 모양(`shared/kit_*.bin`)과 껍질, 잎 그림(`shared/textures`)을 모든 장소가 함께 쓴다. 숲 나무는 단계마다 한 단계 단순한 모양(가까움 단계에서 중간 모양, 중간 단계에서 먼 모양)이고, 멂 단계에는 셋 중 하나만 선다. 버전은 tileset, 모든 타일, 모양 파일의 해시 |


새 모양: `make_trees.py`의 관목(`shrub`, 짧은 줄기에서 키운 둥근 덤불 약 2 m)과 풀(`grass`, 세 장 엇갈린 카드에 그린 풀잎 네 가지, `shared/textures/grass.png`). 관목은 멂 단계에 없고 가까움 단계에서도 중간 모양(덤불 14개, 112 삼각형)이다. 풀은 가까움 단계(카메라 약 200 m 안)에만 선다.

그리는 횟수 줄이기(같은 날 사용자 질문 "몇 개로 묶는 게 이득 아닌가"): 같은 모양은 이미 인스턴싱으로 타일마다 한 번에 그리므로 풀 덤불을 몇 개씩 묶어도 그리는 양은 같다. 대신 재 보니 부담은 삼각형보다 타일마다 모양 종류 수만큼 그리는 횟수였다. 그래서 중간과 멂 단계에서는 수종마다 첫 변형 하나만 쓴다(크기는 나무마다 맞춤). 올림픽공원에서 나무로 늘어나는 프레임 시간 4.2 → 3.5 ms, 타일 14.3 → 11.7 MB.

장소 목록, 작업 스크립트(`build_place.sh`), 사진과 나무를 겹쳐 보는 도구(`tools/tree_overlay.py`), 사진 색 재기(`tools/probe.py`), 화면 확인(`shoot_places.mjs`)은 `data/workspace/logs/runs/20261217-place-trees`.

## 산 숲 덮기 (2026-12-17)

사용자: 산도 공원처럼 덤불처럼 빽빽하게, 가까이 볼 일은 없으니 부하 없이. 장소마다 나무 칸(반경 600~1000 m) 바깥에서 5 km까지 OSM 숲(natural=wood, scrub, landuse=forest)을 둥근 숲 덩어리(`mound`, 지름 약 12 m, 삼각형 40개, 줄기 없음, 먼 덤불 그림을 덮은 불투명 재질)로 11 m 간격 흔든 격자에 덮는다. 지역 z15 사진은 북쪽 산이 잎 없는 계절이라 숲을 고르는 데 쓰지 않고 밝은 곳(바위, 지붕)과 물만 뺀다.

| 단계 | 도구 | 하는 일 |
|---|---|---|
| 1 | `forest_extract.py <pbf> 서 남 동 북 <geojson>` | 지역의 숲 영역(약 1분 반) |
| 2 | `photo_mosaic.py ... 15` | 지역 사진 z15(약 3.8 m) |
| 3 | `hill_canopy.py <DB> <숲 geojson> <지역 사진>` | DB에 `hills3d.json`(덩어리마다 위치, 크기, 높이 7~11 m, 땅 높이) |
| 4 | `tree_tiles.py` | `hills3d.json`이 있으면 덩어리를 따로 묶는다: 2 km 칸은 아홉에 하나를 세 배 넓게, 1 km 칸은 셋에 하나를 1.7배, 500 m 칸은 모두. 땅에 2.5~3.5 m 묻어 먼 거리의 거친 지형에도 뜨지 않게 |

장소마다 덩어리 3만~16만 개, 타일은 장소당 3~11 MB 늘었다. 하늘공원(나무, 채움, 산 모두)에서 프레임 7.3 → 10.8 ms. 지역 범위와 장소 목록은 `data/workspace/logs/runs/20261217-place-trees/hills_region.json`, 숲 `seoul_woods.geojson`, 사진 `photo/seoul_z15.png`.

## 타일 하나를 적게 그리기 (2026-12-17)

드론 비행실의 한 프레임에서 그리기 명령 350~440개 중 250~330개가 나무였다. 한 모양(줄기, 잎, 덤불)이 재질마다 따로 그려졌고, 한 타일에 수종의 변형이 여러 개 섰기 때문이다. 아이폰은 명령 하나에 약 150 µs가 든다. 그래서 모양 하나를 한 번에 그리도록 묶었다.

- 그림 한 장: `make_trees.py`의 `atlas()`가 잎, 덤불, 풀, 나무껍질을 2048×2048 한 장(`shared/textures/atlas.png`)에 모은다. 왼쪽 위가 잎, 오른쪽 위가 덤불, 왼쪽 아래가 풀, 나머지 칸이 껍질이다.
- 재질 둘: `tree_glb.py`의 `"tree"`(잎이 뚫리는 재질)와 `"mound"`(산 숲 덩어리, 불투명)만 쓴다. 껍질처럼 반복하던 좌표는 `atlas_uv`가 칸 안에서 접어 넣는다.
- 모양 하나에 조각 하나: `kit_binary_merged`와 `tile_glb_merged`가 줄기와 잎을 한 조각으로 합쳐, 인스턴싱 한 번에 나무 한 종류가 다 그려진다.
- 타일마다 종류 줄이기(`tree_tiles.py`): 가까움 단계는 수종마다 변형 하나, 그 밖은 첫 변형만 쓴다. 숲 안이거나 가까움 단계가 아니면 느티나무와 작은 나무는 활엽수 모양으로 그린다. 풀은 가장 많은 두 모양만 가까움 단계에 선다. 관목은 멂 단계에 없다. 크기는 `scale_for`가 나무마다 맞춘다.
- 공용 묶음은 `ground_trees/shared/kit_<해시>.bin`과 그림 한 장이고, 장소의 `meta.json`에 그리는 횟수(`draws`)가 적힌다. 열한 곳이 타일 426~994개에 1,086~3,041번이다.

결과: 올림픽공원에서 나무 타일 28~32개가 120~125번에 그려진다(전에는 250~330번). 앱 쪽 세부 기준은 `ground_trees.js`의 `TREE_DETAIL`(고화질 12, 자동과 균형 16, 경량과 휴대폰 28, 휴대폰 경량 40)이 화질과 기기에 따라 고른다. 그림이나 모양을 바꾸면 `make_trees.py` → `tree_tiles.py` 순서로 열한 곳을 다시 만든다(`runs/20261217-place-trees/build_place.sh`).
