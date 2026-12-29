# 높은 곳에서 본 땅

수 km 상공부터 지평선까지 땅과 바다의 색을 정하는 그림이다. `tools/visual_assets/build_overview_land.py`가 만들고 `visualization/web/overview_land.js`가 읽는다. 항공사진은 들어 있지 않다. 사진은 화면에서 잔 명암만 보탠다.

권역마다 2048² 그림이 두 장이다. 가운데는 한 점이 약 40 m이고 바깥으로 갈수록 성기어져 600 km까지 닿는다.

| 그림 | 빨강 | 초록 | 파랑 |
| --- | --- | --- | --- |
| `*_cover.webp` | 숲의 몫 | 시가지의 몫 | 물의 몫 (나머지는 들) |
| `*_lie.webp` | 동쪽으로 오르는 기울기 | 북쪽으로 오르는 기울기 | 숲은 상록수, 들은 밝기, 시가지는 빽빽한 정도, 물은 얕은 정도 |

계절의 색은 그림에 없다. `season_palette.js`의 색을 화면에서 입힌다.

| 자료 | 쓰임 | 이용 조건 |
| --- | --- | --- |
| [OpenStreetMap 기여자](https://www.openstreetmap.org/copyright), [한국 추출본](https://download.geofabrik.de/asia/south-korea.html) | 숲, 들, 시가지, 건물, 길, 물, 해안선 | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| [FABDEM V1-2](https://doi.org/10.5523/bris.s5hqmjcdj8yo2ibzi9b4ew3sn) (브리스틀 대학교, Fathom, 원자료 Copernicus WorldDEM-30 © DLR e.V. 2010-2014, © Airbus Defence and Space GmbH 2014-2018) | 기울기, 산과 골짜기 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| NASA Earth Observatory, Blue Marble Next Generation | 지형 자료가 없는 북쪽과 먼 나라의 바다와 숲 | 공공 저작물 |
