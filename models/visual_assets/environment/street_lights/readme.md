# 통합 운용 도로, 야간 조명과 한강

도로선은 [OpenStreetMap 기여자](https://www.openstreetmap.org/copyright)의 [한국 추출본](https://download.geofabrik.de/asia/south-korea.html)을 이용했다. 이 폴더의 `capital.bin`, `capital_roads.bin` 및 `ulsan.bin`, `ulsan_roads.bin`은 각각 수도권과 울산권에서 추출한 파생 데이터베이스이며 [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/)으로 제공한다. 원본 및 파생 파일의 출처와 해시는 [sources.json](sources.json)에 있다.

도로 위 등기구의 간격, 색, 밝기는 추정값이다. 실측 가로등, 교통 흐름, 항행등 또는 항공장애물의 존재를 나타내지 않는다. 도로 등급, 차로 수, 일방통행, 교량, 조명 태그에 따라 도로 가장자리에 배치한다. 무조명으로 표시된 도로, 터널, 지하 구간, 전면 지붕이 있는 구간, 비공개 도로는 제외한다. 좌표는 각 도시의 WGS84 중심 접평면에 미터 단위로 투영한다. 지형과 실제 고가 구조물의 차이, 개별 태그의 누락, 일부 경계에서의 잘림이 있을 수 있다.

## 재생성

저장소 밖 또는 작업 데이터 영역에 해당 원본 PBF를 준비한다. 오프라인 생성 환경은 Python 3.12와 osmium 4.4.0을 사용했다. 대시보드 실행에 이 의존성이나 PBF가 필요하지 않다.

```powershell
python tools/visual_assets/build_street_lights.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf
python -m pytest -q tests/visual_assets/test_street_lights.py
```

NL01은 이 폴더 안에서만 쓰는 리틀 엔디언 자산 형식이다. 32바이트 헤더는 식별자, 가로 칸 수, 세로 칸 수, 조명 수, 중심 경도·위도를 담는다. 이어지는 32비트 정수 배열은 남서쪽에서 동쪽으로, 다음 줄은 북쪽으로 읽는 4096m 격자의 시작 인덱스이며 맨 뒤에 전체 개수를 둔다. 각 점의 하위 12비트는 동쪽, 다음 12비트는 북쪽 거리(m)이며 상위 8비트는 도로 등급(2), 교량(1), 색상 그룹(3), 점등 태그(1), 예약(1) 순이다.

RL01은 야간 조명에만 쓰는 간선도로 선분이다. 조명의 방향과 도로의 굽음을 결정한다. 일방통행 역방향 태그도 반영한다. 차량 위치나 운행 데이터를 포함하지 않는다. NL01과 동일한 중심·격자·인덱스를 쓰며 각 선분은 12바이트다. 중심점이 속한 칸의 남서쪽을 기준으로 시작과 끝의 동·북 좌표를 25cm 단위 부호 있는 16비트 정수 네 개로 기록한다. 이어서 선을 따라 이동한 거리(256m 주기, 1/256m 단위)와 차로 수(4비트)·교량(1)·일방통행(1)·도로 등급(2)을 담은 16비트 정수 두 개가 온다. 한 선분은 양자화 전 최대 256m 길이로 나눈다.

## 수도권 도로 포장

`capital_pavement.bin`에는 위와 동일한 한국 추출본에서 얻은 일반 도로와 연결로, 주택가 이면도로가 들어 있다. [OpenStreetMap 기여자](https://www.openstreetmap.org/copyright)의 자료를 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)으로 제공한다. 원본과 출력 파일의 해시는 [pavement_sources.json](pavement_sources.json)에 있다. 야간 조명용 RL01과 형식 및 좌표를 공유한다. 마지막 정수의 상위 8비트는 도로 전체 폭을 25 cm 단위로 표시한다. 폭이 없으면 차로 수와 도로 등급으로 추정한다.

무조명 도로도 포함한다. 비포장으로 명시된 도로와 터널, 지하, 건물 내부, 출입 제한 구간은 제외한다. 교량 선분은 기존 입체 교량 재질을 유지하기 위해 지면에 칠하지 않는다. 교차로는 겹친 도로를 하나로 합친다. 3D 실사 화면은 카메라에서 약 1.5 km 이내의 노면에만 재질을 입힌다. 지형, 차선, 통행 가능 여부와 충돌 판정에는 영향이 없다. 도로 태그에 누락이나 오류가 있을 수 있고 위성 사진의 촬영 시점과 다를 수 있다.

`road_stone.bin`은 [Asphalt 04](https://polyhaven.com/a/asphalt_04) 사진의 휘도 표본 256×256개를 1바이트씩 담았다. CC0 자료이며 촬영은 Sergej Majboroda, 처리는 Jenelle van Heerden이 담당했다. 저장소에 있는 [도로 질감 원본](../urban_photography/attribution.md)을 사용했다. 브라우저가 별도 사진 자료를 요청할 필요가 없다.

재생성에는 Python 3.12, osmium 4.4와 Pillow를 사용한다.

```powershell
python tools/visual_assets/build_road_pavement.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf
python -m pytest -q tests/visual_assets/test_street_lights.py
node --test tests/web_live/browser/night_roads.test.mjs
```

## 수도권 노면 표시

아스팔트와 동일한 [OpenStreetMap 기여자 자료](https://www.openstreetmap.org/copyright)를 사용한다. 세 RL01 파생 데이터베이스에도 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)을 적용한다. [차선과 화살표](lane_sources.json), [횡단보도와 정지선](crossing_sources.json)에 원본, 해시, 필드와 개수를 기록했다.

- `capital_crossings.bin`은 차도와 같은 노드를 공유하는 보행 횡단 지점을 담는다. 그려진 보행 경로가 있으면 그 방향을 따르고 없으면 차도에 직각으로 둔다. 신호등만으로 횡단보도를 추가하지 않는다. 연결된 도로를 따라 신호가 있는 횡단보도의 진입 방향을 판별하고, 방향이 모호하거나 교차로에 걸치는 급한 사선에서는 정지선을 생략한다.
- `capital_lanes.bin`은 지상 도로 양방향의 차로 수, 도로 폭, 버스전용차로 위치와 점선 시작 거리를 담는다. 도로 등급과 차로 수를 이용한 추정이 포함된다. 교차로 경계와 인접 횡단보도에서 선을 끊는다. 경부간선도로 사임당로 상부의 두 교량은 별도 모델 재질을 사용한다.
- `capital_arrows.bin`은 방향이 명시된 `turn:lanes` 계열에서 추출한 차로별 진행 표시다. 차로 중앙의 직선 구간에 화살표를 놓고 횡단보도와 겹치면 뒤로 물리거나 생략한다.
- 선의 폭, 색, 마모, 정지선과 화살표의 위치는 시각화용 추정이다. 점선의 기본 길이와 간격은 [국내 도로 노면표시 규격표 1-1](https://www.g2b.go.kr/pn/pnp/pnpe/UntyAtchFile/downloadFile.do?bidPbancNo=20240301358&bidPbancOrd=000&fileSeq=23&fileType=&prcmBsneSeCd=07#page=96)을 참고했다. 시간제 버스전용차로의 운영 시간, 도로 통행 가능 여부와 충돌 판정은 반영하지 않는다.

같은 추출본으로 아스팔트 자료를 만든 뒤 다음 순서로 생성한다. 차선 생성 시 앞에서 만든 횡단보도 자료를 읽는다.

```powershell
python tools/visual_assets/build_road_crossings.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf
python tools/visual_assets/build_road_lanes.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf
python -m pytest -q tests/visual_assets/test_road_crossings.py tests/visual_assets/test_road_lanes.py tests/visual_assets/test_road_bridges.py
node --test tests/web_live/browser/road_markings.test.mjs
```

브라우저는 카메라 근처의 4,096 m 구역만 범위 요청으로 읽고, 아스팔트 작업 스레드에서 1,016 m 단위로 표시할 선분을 고른다. 2 m 격자에는 선분 번호만 둔다. 실사 화면에서 실제 선분까지의 거리를 픽셀마다 구해 페인트 폭을 유지한다. 한 격자에 겹친 대각선 두 개도 각각 표시할 수 있다. 전용 텍스처는 PC 기준 3 × 3장(9.56 MiB), 휴대폰은 2 × 2장(4.25 MiB)이다. 높이 올라가면 해제한다. 표시용 자료를 받지 못해도 아스팔트는 계속 그린다.

## 수도권 모의 도로 교통

`capital_traffic.bin`은 같은 한국 OpenStreetMap 추출본으로 만든 ODbL 1.0 파생 데이터베이스다. © OpenStreetMap contributors, via Geofabrik. 출처, 원본 및 노면·횡단보도 자료의 해시, 구간 수는 [traffic_sources.json](traffic_sources.json)에 기록한다. 포장과 노면 표시 자료를 먼저 만들고 같은 원본으로 교통 자료를 생성한다.

ST01은 수도권 포장과 같은 동경 126.85°, 북위 37.55° 기준 4,096m 격자(20×10)를 쓴다. 앞 2,156바이트는 헤더, 셀 색인, 회전 마스크, 경부고속도로 교량 두 상판의 접속점 및 높이다. 물리 구간당 24바이트에 0.25m 단위 양 끝 좌표, 연결점 번호, 방향별 차로·회전·버스 정보, 폭, 속도, 신호 및 교량 구분을 저장한다. 평면 좌표가 겹쳐도 연결점 번호가 다르면 합류하지 않는다.

실사 3D 지형에서 Web Worker가 시점 주변 구간만 읽고, 기존 횡단보도와 정지선을 차로별 경로에 대응시킨다. 차로 수와 속도가 빠진 곳에는 도로 등급별 추정값을 쓴다. 회전은 지도에 있는 차로별 방향과 연결 형태를 따른다. 각 교차로는 시작 시각을 달리한 96초 모의 신호를 쓰며 직진·우회전과 보호 좌회전, 보행 시간을 분리한다. 실시간 신호·교통량이나 실제 차량의 궤적을 제공하지 않는다. 노면과 연결 정보가 부족한 도로, 터널, 상판이 없는 고가 구간에서는 표시가 제한된다.

교통 전용 작업 스레드가 시야와 거리에 따라 화면에 보낼 대상을 먼저 선별한다. 주변에서 계산하는 차량 수와 표시하는 차량 수는 다르다. 표시 상한은 차량·보행자·신호등 순서다.

| 부하 단계 | PC 표시 상한 | 모바일 표시 상한 | 작업 스레드 차량 목표(PC / 모바일) | 최소 갱신 간격(PC / 모바일) |
| --- | --- | --- | --- | --- |
| 기본 | 230·72·100 | 78·26·40 | 780 / 255 | 67 / 100 ms |
| 절약 | 146·47·66 | 53·18·28 | 548 / 178 | 100 / 140 ms |
| 높은 부하 | 80·27·38 | 32·12·18 | 336 / 108 | 150 / 200 ms |

성능 우선 설정과 일반 비행 추적 중에는 절약 단계부터 사용한다. 화질 우선 비행에서는 화면이 느려지기 전까지 기본 단계를 허용한다. 화면 갱신 간격이 길어지면 멀리 있는 차량과 그림자부터 줄이고, 여유가 3.6초 이상 지속되면 한 단계씩 복원한다. 영상 녹화 중에는 단계를 유지한다. 가까운 차가 갑자기 사라지지 않도록 작업 스레드의 차량 수는 목표까지 점진적으로 줄인다. 정지 장면에서는 기존 그래픽 버퍼를 재사용하고 지형 갱신만 주기적으로 확인한다.

교통은 장면 연출에만 사용한다. 비행 물리, 센서, 충돌 판정, 녹화된 비행 상태를 변경하지 않는다. 재생 위치를 크게 건너뛰면 주변 차량을 다시 배치한다.

```powershell
python tools/visual_assets/build_street_traffic.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf
python -m pytest -q tests/visual_assets/test_street_traffic.py
node --test tests/web_live/browser/street_traffic*.test.mjs tests/web_live/browser/street_crossings.test.mjs
```

## 주야간 원거리 고층 건물

`capital_skyline.json`과 `ulsan_skyline.json`도 동일한 한국 추출본으로 만든 ODbL 1.0 파생 데이터베이스다. [skyline_sources.json](skyline_sources.json)에 원본과 출력 해시, 열 이름, 추정 건수를 기록한다. 바닥 윤곽을 감싸는 직사각형 중심을 경위도로 담고 장축의 회전은 동쪽에서 북쪽이 양수다. 음수 ID는 노드, 양수 ID는 웨이다. 지상 높이가 96~590m인 폐합 건물 윤곽 중 면적과 폭 조건을 통과한 것을 담았다. 원본 높이가 없으면 주거 등은 층당 3m, 업무·상업은 3.6m로 추정한다. 이 값은 마지막 열이 1이다.

주요 예외는 [남산서울타워](https://korean.visitseoul.net/attractions/%EB%82%A8%EC%82%B0%EC%84%9C%EC%9A%B8%ED%83%80%EC%9B%8C_/36) 236.7m, [롯데월드타워](https://www.kpf.com/project/lotte-world-tower) 555m, [Three IFC](https://www.ifcseoul.com/en/NE_02_01.asp?list_num=8&num=130) 284m다. 처음 두 건물은 넓은 부속 시설 대신 축을 기준으로 그린다. 외형과 조명은 시각적 근사다. 이미 화면에 올라온 지형 높이를 읽을 수 없을 때는 권역별 기준 높이를 쓴다. 이 레이어는 상세 지도에 빠진 모든 건물을 채우지 않으며 경로 계산, 충돌, 센서 판정 또는 항공장애물 자료로 사용하지 않는다.

```powershell
python tools/visual_assets/build_city_skyline.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf
python -m pytest -q tests/visual_assets/test_city_skyline.py
node --test tests/web_live/browser/city_skyline.test.mjs
```

### 중층 건물과 상세 지도 사이의 전환

`capital_blocks.bin`과 `ulsan_blocks.bin`은 위 고층 건물과 같은 OpenStreetMap 기여자 원본과 ODbL 1.0 배포 조건을 사용한다. 같은 생성 명령으로 함께 만든다. 높이 또는 층수가 있는 지상 건물 중 18m 이상 96m 미만의 윤곽을 추리고 약 80m 간격의 경위도 격자마다 높이와 바닥 크기를 고려해 대표 건물 하나를 남긴다. [skyline_sources.json](skyline_sources.json)의 `districts`에 개수, 범위, 추정 건수 및 SHA-256이 있다. 건물 외관과 창 조명은 시각적 근사이며 운항 판단, 장애물 판정 및 센서에는 쓰지 않는다.

DC01은 4바이트 식별자와 리틀 엔디언 32비트 건물 수에 이어 건물마다 8바이트를 기록한다. 첫 4바이트는 권역의 서쪽에서 동쪽, 남쪽에서 북쪽으로 각각 0~65535에 대응하는 16비트 좌표다. 다음 1바이트는 높이(m)와 최상위 비트의 주거 표시, 나머지 3바이트는 장축 길이(m), 단축 길이(m), 동쪽 기준 각도에 90을 더한 값이다. 지형은 포함하지 않는다. 화면에서 이미 읽은 지면 높이를 인접 건물과 공유하고, 없을 때 권역 기준 높이를 쓴다.

렌더링은 3D 실사 모드에서 기상 시정, 사용자의 건물 표시 거리, 카메라의 화각과 화면 크기를 적용한다. 표시된 VWorld 건물 타일의 경위도 범위별로 대체 건물을 서서히 감춘다. 지도의 빈 곳을 전부 채우지는 않으며 타일 경계와 지형에 오차가 있을 수 있다.

## 한강 수면 경계

`han_banks.bin`은 도로와 같은 한국 추출본의 한강 다중폴리곤 [152336](https://www.openstreetmap.org/relation/152336)과 [3769500](https://www.openstreetmap.org/relation/3769500)을 합쳐 만든 ODbL 1.0 파생 데이터베이스다. [han_sources.json](han_sources.json)에 해시와 범위를 기록한다. 서비스 실행 시 원본 PBF를 가져오지 않는다.

HBR1은 경도 127°, 위도 37.56°의 WGS84 접평면에 맞춘 부호 있는 거리장이다. 셀 중심에서 가장 가까운 경계 선분까지의 거리는 물 쪽이 양수, 땅 쪽이 음수다. 12.5m 간격으로 남서쪽부터 동쪽으로 경계까지의 거리를 0.5m 단위로 기록한다. 섬은 내부 고리로 보존한다. 32바이트 리틀엔디언 헤더는 식별자, 가로·세로 칸 수, 셀 간격, 중심 경도와 위도, 본문 CRC32 순서다. 이어지는 16비트 길이의 상위 두 비트가 00이면 다음 N바이트 그대로, 01이면 0을 N번, 10이면 255를 N번 쓴다. N은 하위 14비트다.

현장 수위 변동이나 홍수 범람을 표현하지 않는다. 수면 높이는 기존 지형 표본에서 가져온다. 교량과 지붕은 보이는 표면의 깊이와 방향으로 걸러 낸다. 수면 그림자와 반사는 화면 안의 기하에 한정되며 경계에서 서서히 약해진다. 원본 자료 범위 바깥이나 자료 오류가 생겼을 때는 기존 지형 기반 판정을 유지한다.

화면 속 물결은 관측 바람과 별개로 한강의 굽이를 따라 서쪽으로 이동한다. `river_surface.js`의 `HAN_CENTRES_M`은 위 한강 경계의 동서 1 km 간격 단면에서 각 250 m 폭 안쪽 수면의 평균 북쪽 좌표를 추린 값이다. 동일한 ODbL 1.0 조건을 적용한다. 물결 속도는 시각적 추정값이며 수문 관측 자료가 아니다. `han_banks.test.mjs`가 각 단면과 원본 거리장의 일치를 확인한다.

화면용 `seoul_banks.bin`은 한강 경계에 [탄천 다중폴리곤 9035438](https://www.openstreetmap.org/relation/9035438)을 더했다. 출처와 ODbL 1.0 적용 범위는 [seoul_sources.json](seoul_sources.json)에 있다. 탄천 물결은 잠실에서 북쪽으로 이어진다. 지형을 만드는 계산에는 기존 `han_banks.bin`만 사용한다.

오프라인 재생성에는 Python 3.12, NumPy, osmium 4.4, Shapely 2를 쓴다.

```powershell
python tools/visual_assets/build_han_banks.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf
python tools/visual_assets/build_han_banks.py data/workspace/datasets/night_roads/south-korea-261211.osm.pbf --display
python -m pytest -q tests/visual_assets/test_han_banks.py
node --test tests/web_live/browser/han_banks.test.mjs
```
