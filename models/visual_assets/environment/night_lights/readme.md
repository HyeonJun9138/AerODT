# 길 밖의 야간 조명

`capital.bin`과 `ulsan.bin`은 도로에 딸리지 않은 등을 담는다. 단지 안 길, 공원 산책로, 주차장, 승강장, 공항 계류장, 운동장, 공장 마당과 상점 앞 조명이다. 자리는 [OpenStreetMap 기여자](https://www.openstreetmap.org/copyright)의 지도에서 얻은 파생 데이터베이스이며 [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/)으로 제공한다. 등의 수와 간격, 색과 밝기는 추정값이고 실측이 아니다.

형식은 `../street_lights`의 NL01과 같다(읽는 곳은 `visualization/web/night_road_raster.js`). 점마다 하위 두 비트는 세기(3은 넓게 비추는 높은 조명탑), 3~5번 비트는 색상 그룹, 7번 비트는 상점 앞 조명이다. 사실적 표현의 야간 화면에서만 읽으며, 파일이 없으면 가로등만 남는다.

```powershell
python tools/visual_assets/build_night_lights.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf
```

원본 지도와 두 파일의 해시는 [sources.json](sources.json)에 있다.

## 높은 곳에서 본 땅의 불빛

`far_capital.bin`과 `far_ulsan.bin`은 여객기 고도에서 우주까지 올라간 시점에 쓰는 지도다. 도로와 산업 단지, 항만, 상업 지역, 계류장이 땅 한 칸에서 위로 보내는 빛의 양을 네 겹으로 담는다. 도시 남쪽 땅은 40 m, 지역 둘레 123 km는 80 m, 이웃 도까지 369 km는 360 m, 전국은 1,200 m 칸이다. 겹마다 빛, 색(흰 등의 몫), 번짐이 있고, 80 m 겹에는 강과 바다 위에 어리는 빛이 더 있다. 값은 지도에 있는 길의 등급과 길이에서 어림했고 실측 야간 사진은 쓰지 않았다.

형식은 FL01이다. 머리에 성긴 칸의 배수와 지역 중심의 경도와 위도, 이어 겹마다 가로 칸 수와 칸 크기와 중심에서 북쪽으로 옮긴 거리(m)가 있고, 나머지는 zlib로 묶은 바이트이며 첫 행이 남쪽이다. 밝기는 제곱근으로 적었다. 읽는 곳은 `visualization/web/far_lights_raster.js`이고, 해시는 [far_sources.json](far_sources.json)에 있다.

```powershell
python tools/visual_assets/build_far_lights.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf
```
