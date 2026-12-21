# 터미널 시설물 모델

버티포트 스튜디오의 여객 터미널 화면(타이쿤 시점: 30~60° 내려다보기, 8~40 m 거리)에 놓는 실내 시설물이다.
현대 한국 공항·UAM 터미널 실내를 기준으로 흰색·회색 도장, 스테인리스, 오크, 쿼츠 상판, 어두운 화면 유리와 그 위의
밝은 화면, 맑은 유리를 쓴다. 모두 `project_support/tools/visual_assets/build_terminal_furniture.py`가 외부 자료 없이
만들며, 같은 입력이면 바이트까지 같은 파일이 나온다. 사람은 들어 있지 않다.

```
project_support/environment/python_venv/Scripts/python.exe project_support/tools/visual_assets/build_terminal_furniture.py [--preview <폴더>]
```

## 좌표 약속

- glTF 2.0, 미터, +Y 위, 앞(손님 쪽)이 +Z, 원점은 바닥(y = 0) 위 점유 면적의 가운데.
- `manifest.json`(schema_version 1)의 `footprint_m`은 [x 폭, z 깊이], `height_m`은 높이다. 모두 실제 모델 경계와 같다.
- 지점은 모델 자기 좌표의 바닥 위 [x, z]다.
  - `service_m`: 응대받는 사람이 서는 곳, `queue_dir`: 그곳에서 줄이 늘어나는 방향(단위 벡터)
  - `staff_m`: 직원이 서거나 앉는 곳, `seats_m`: [x, z, heading] (heading 0 = +Z를 봄, 90 = +X를 봄)
  - 종류별 추가: `pass_dir`(출입문·보안검색을 지나는 방향), `doors_m`(화장실 남·여 입구), `portal_m`(탑승구 승강기 문),
    `lane_m`(신원 확인 e-gate 통로 입구), `seat_height_m`, `belt_end_m`·`belt_height_m`(줄 기둥 벨트 끝)

## 재질

- 메시 하나, 프리미티브 최대 둘. 불투명 PBR 재질 하나는 정점 색(`COLOR_0`, 선형, 자기 그늘을 구워 넣음)과
  32×16 마감 텍스처(셀마다 거칠기·금속도, 밝은 화면·간판은 발광색)를 쓴다. 유리가 있는 모델만 둘째 재질
  (`alphaMode: BLEND`, 양면)을 가진다.
- 대시보드의 Cesium은 반사 환경광이 없어 금속은 실내에서 검게 보이므로 금속도는 낮게(실효 0.2~0.3) 두었다.
- 보이는 모서리는 1~2 cm 모따기(평면 면)로, 쿠션·팔걸이는 둥근 상자(부드러운 법선)로 만든다.

## 종류

| kind | 내용 |
| --- | --- |
| `entrance` | 자동 미닫이 유리문(열린 상태), 알루미늄 틀, 상부 간판, 발판 |
| `exit` | 한 방향 출구 문, 녹색 출구 간판, 바깥쪽 진입 금지 표지, 바닥 화살표 |
| `kiosk` | 셀프 체크인: 기운 터치 화면, 여권 판독기, 카드·탑승권 슬롯, 받침 |
| `id_check` | 신원 확인 데스크(서류 판독기·얼굴 카메라·모니터), 뒤쪽 의자, 유리 날개 e-gate |
| `security_lane` | 금속 탐지 게이트, X선 검색대(납 커튼·롤러·벨트), 바구니 테이블, 출구 롤러, 판독 화면 |
| `cafe_counter` | 오크 루버 앞판, 쿼츠 상판, 에스프레소 기계, 진열장, 계산대, 메뉴판 |
| `table_set` | 원형 테이블과 의자 셋 |
| `shop` | 앞이 열린 매장: 진열대 두 줄, 벽 선반, 계산대, 상부 간판 |
| `restroom` | 타일 벽 화장실 동: 남·여 입구와 그림 표지, 음수대 |
| `lounge_seats` | 빔 의자 5석 |
| `sofa` | 라운지 소파 3석 |
| `gate` | 탑승구: 승강기 유리문, 탑승권 판독기, 직원 데스크, 운항 정보 화면, 게이트 번호 |
| `info_board` | 출발 안내 전광판(FIDS) |
| `queue_post` | 줄 기둥(벨트가 +X로 나감) |
| `plant` | 화분 식물 |
| `bin` | 분리수거함(일반·종이·캔/병) |
