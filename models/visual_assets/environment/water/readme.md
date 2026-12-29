# 물의 지도

한강과 지류, 호수, 운하, 항구, 바다의 물가선과 흐름, 수위를 담은 화면 표시용 자료다. 지형, 비행 계산, 충돌 판정은 이 자료를 쓰지 않는다. 지형이 쓰는 한강 경계는 [street_lights](../street_lights/readme.md)의 `han_banks.bin` 그대로다.

물가선과 하천 중심선, 보와 다리의 위치는 [OpenStreetMap 기여자](https://www.openstreetmap.org/copyright)의 [한국 추출본](https://download.geofabrik.de/asia/south-korea.html)에서 얻었다. 이 폴더의 두 파일은 그 파생 데이터베이스이며 [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/)으로 제공한다. 원본과 출력 파일의 해시는 [sources.json](sources.json)에 있다. 수위는 프로그램의 지형(FABDEM)에서 물가선 안쪽의 높이를 읽어 0.5 m 단위로 맞춘 값이다.

| 파일 | 범위 | 크기 |
|---|---|---|
| `water_capital.bin` | 경도 126.31~127.39, 위도 37.30~37.80 | 230 KB |
| `water_ulsan.bin` | 경도 128.91~129.61, 위도 35.29~35.78 | 55 KB |

다리는 항공사진에만 있는 것(울산 전역, 수도권에서는 V-World 3차원 다리가 없는 고양, 영종, 양평 등)만 담는다. 물이 그 위를 덮지 않게 비워 두려는 것이다. 3차원 다리가 있는 곳은 `build_water_map.py`의 `MODELLED_BRIDGES`에 중심과 반경으로 적었다.

수위는 128 m 칸마다 값 하나다. 바다 옆의 조금 높은 연못은 바다 수위로 적힌다. 아라뱃길은 지형 자료의 물길이 실제보다 좁아 기슭이 물 위로 솟는다. 이 두 곳은 항공사진의 어두운 물빛을 보고 물로 그린다(`night_street_shader.js`의 `waterAt`).

흐름은 관측값이 아니다. 하천 중심선이 하류로 고르게 내려가고 물가로는 흐르지 않는다는 조건으로 계산한 방향이며, 바다와 호수, 갑문 사이의 운하는 멈춘 물로 둔다. 속도는 화면에서 정한다.

## 읽는 순서

브라우저는 카메라가 있는 지역의 파일 하나만 받는다. 작업 스레드(`water_field_worker.js`)가 눈 둘레 1 km, 3 km, 10 km의 세 창을 정사각형 조각으로 그려 공기 패스의 텍스처 한 장에 넣는다(`water_field.js`). 물의 모양과 색은 `water_surface.js`가 그린다.

## 형식 (WTR1, 리틀 엔디언)

64바이트 헤더는 식별자, 격자의 열과 행, 평면의 중심 경도와 위도, 칸 크기(128 m), 격자의 서쪽과 남쪽, 수위의 시작과 단위, 물가선의 수와 바이트, 보의 수와 다리의 수(2바이트씩), 두 목록의 바이트, 압축된 길이 순이다. 나머지는 zlib 한 덩어리이며 다음을 차례로 담는다.

1. 물가선: 고리마다 점의 수, 이어서 앞 점과의 차이를 0.5 m 단위의 가변 길이 정수로 적는다. 물은 고리 안팎을 홀짝으로 가린다.
2. 값이 있는 칸의 비트
3. 칸마다 수위, 동쪽 흐름, 북쪽 흐름의 바이트 면 셋. 한 행 안에서 앞 칸과의 차이로 적는다.
4. 보: 선마다 점의 수와 차이
5. 다리: 선마다 반폭(0.5 m 단위), 점의 수와 차이

## 재생성

```powershell
python tools/visual_assets/build_water_map.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf data/workspace/terrain/fabdem_v1_2/package
python -m pytest -q tests/visual_assets/test_water_map.py
node --test tests/web_live/browser/water_field.test.mjs
```
