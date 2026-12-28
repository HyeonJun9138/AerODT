# 0115 지도 로딩과 건물 GPU 업로드의 작업 단위 제한

날짜: 2026-09-22

## 배경

조종석의 반복 DOM 갱신을 줄인 뒤에도 새 지도와 건물을 불러올 때 끊김이 보고됐다.
기존 footprint 생성은 JS 루프를 양보하지만 한 셀의 모든 GeometryInstance를
하나의 Cesium Primitive에 넘겼다. 비동기 geometry 계산이 끝난 뒤의 GPU 버퍼
생성은 렌더링 스레드에서 한꺼번에 진행된다. 이는 코드상 확인한 큰 작업 단위이며
이번 변경 전후 실제 GPU stall 시간을 비교한 결과는 아니다.

## 결정

- 건물 geometry를 최대128 instance 또는4096 입력 정점 단위로 나눈다.
  단일 polygon은 형태와 hole을 보존하기 위해 분해하지 않으므로 정점 한도를 넘을 수 있다.
- StagedPrimitive는 하나의 layer 안에서 한 렌더 프레임에 하나의 미완료 chunk만
  Cesium.update에 넘긴다. 준비된 geometry 그리기는 늦추지 않는다.
- 기존 셀은 대체 셀이 모두 준비될 때까지 표시한다. 숨겨진 대체 셀도 업로드를
  진행하며, 취소나 폐기에서는 소유한 모든 자원을 해제한다.
- 건물 응답 정리와 geometry 준비를 작은 task로 나누고, 정확한 지형 샘플 요청은
  최대96개씩 수행한다. 원래 해상도, 정점, 건물 quota, 착륙 판정은 바꾸지 않는다.
- Cesium1.143 QuadtreePrimitive의 `_loadQueueTimeSlice`를 기존5ms에서1ms로 제한한다. 2026-12-28부터 1ms는
  움직이는 화면의 값이고, 멈춘 화면은 1~5ms, 로딩 화면 아래는 6ms다(`terrain_layer.js`의 GroundQueuePace).
  이 큐는 지형과 지도 영상 처리를 함께 진행한다. public 설정이 없어
  `terrain_layer.configureTileLoadSlice` 하나에 필드 존재 및 숫자 검사를 둔다.
  메인 지도와 external camera 모두 적용하며, 없는 버전에서는 아무것도 하지 않는다.
  height callback slice 및 native 물리에는 손대지 않는다.

## 한계와 검증

시간 제한은 soft budget이다. 하나의 복잡한 polygon, 텍스처 업로드나 shader link는
중간에 선점할 수 없다. 장면 draw call은 묶음 수만큼 늘며 신규 상세 표시까지의 시간은
길어질 수 있다. FPS 보장은 아니다. Cesium 버전 변경 때 아래 구현과 호환 시험을 확인한다.
공용 상태 계약이나 wire schema 변경은 없다.

- [Cesium1.143 Primitive](https://github.com/CesiumGS/cesium/blob/1.143/packages/engine/Source/Scene/Primitive.js): createVertexArray, update
- [Cesium1.143 QuadtreePrimitive](https://github.com/CesiumGS/cesium/blob/1.143/packages/engine/Source/Scene/QuadtreePrimitive.js): processTileLoadQueue, _loadQueueTimeSlice
- `staged_primitive.test.mjs`: 프레임 제한, 다중 셀 공유, 숨김, 취소, 준비 완료, 지도 호환 설정
- `vworld_layers.test.mjs`: 기존 quota, 교체, holes, terrain batch, 취소 자원 해제

## 2026-09-22 인접 로딩 경로 점검

- EntityScene 사전 로딩의 기존 promise chain은 실제 loadWarmAsset 반환값을
  보관하지 않아 여러 자산을 동시에 시작했다. 실제 promise를 연결하고 GPU
  ready 및 250ms warm-up 종료까지 기다린다. GPU 준비 오류/10초 timeout/장면
  폐기는 대기, listener, 임시 모델을 정리해 다음 작업이 영구 대기하지 않게 한다.
- FlightTrackLayer는 기록 궤적과 두 정점짜리 실시간 연결선을 별도
  PolylineCollection으로 분리한다. 전체 기록은 기존 3초 조회 때만 갱신하고
  조종 중 위치 갱신은 연결선만 변경한다. 서버 기록이나 표시 위치를 변경하지 않는다.
- LocalTerrainProvider의 경계 혼합은 동일 공식을 사용하되 최대256개의
  world-mesh 보간 또는2ms마다 양보한다. 여러 응답이 동시에 완료돼도 공용
  terrain_work_yield는 paint 기회 이후 task에 한 continuation만 재개한다.
  숨겨진 탭은100ms fallback이 있다. 로컬 높이만 복사하는 내부 타일에는
  불필요한256픽셀 한도를 적용하지 않는다. 취소 시 fallback을 새로 시작하지 않는다.
- mergeHeightTile 동기 함수는 유지하며 실행 provider만 sliced 경로를 사용한다.
  65x65 값 전체, 경계 가중치, tile mask와 credit을 유지한다. native 물리 지형 및
  기존 local/conditioned source 선택은 바꾸지 않는다.

새 시험은 사전 로딩 직렬화/오류/timeout/폐기, 프레임 간 DEM 작업 분리,
동기·비동기 높이값 일치, 취소, 60프레임 궤적 기록 버퍼 쓰기0회를 확인한다.
실제 브라우저 FPS는 아직 측정하지 않았다. 지도 경계의 완성 시간 및 전체 사전
로딩 시간은 늘 수 있고, 한 번의 world interpolation/GPU upload 자체는 선점할 수 없다.

## 2026-11-20 MUMT 지도: 시간 한도가 있는 지형 작업 줄

- 사용자 보고: MUMT 지도는 화면을 바꿀 때마다 지상 타일이 UAM보다 지나치게 늦게 들어온다.
- 측정 방법:
  - 확인 서버에서 헤드리스 Edge로 FighterSim의 기체 0→1→3→0을 차례로 따라갔다.
  - 지구가 모든 타일을 들였다고 할 때까지의 시간을 쟀다.
  - 헤드리스 Edge의 프레임 간격은 33 ms에 묶여 있다.
- 측정 결과:

  | 설정 | 0 | 1 | 3 | 다시 0 |
  |---|---|---|---|---|
  | 기본 | 8.2초 | 4.4초 | 4.6초 | 7.9~8.8초 |
  | 캐시 768 | 8.0초 | 1.9초 | 3.3초 | 2.1초 |
  | 캐시 768, paint마다 4 ms(8·12 ms도 같음) | 5.7~5.9초 | 1.3초 | 2.2초 | 1.6~1.8초 |
  | 캐시 768, 16 ms 창마다 4 ms(채택) | 2.8~3.0초 | 1.3초 | 2.2초 | 1.5초 |
  | 캐시 768, 줄 없음 | 2.7~3.0초 | 1.2초 | 2.2초 | 1.4~1.6초 |
  | 최종 코드 | 3.1~3.3초 | 1.2~1.3초 | 2.2초 | 1.5~1.6초 |

  - 줄 없음에서는 41 ms 프레임이 한 번 나왔다. 나머지 설정은 모두 34 ms 이하였다.
  - 영상을 한 겹 빼거나 계속 렌더하면 각각 0.3초 안팎이 줄었다.
- 원인:
  - 위 결정대로 공용 `terrain_work_yield`는 paint 기회마다 continuation 하나만 재개한다.
  - 내부 타일 하나의 혼합은 1 ms도 걸리지 않지만, 다음 타일은 다음 프레임을 기다린다.
  - 처음 가는 곳에서는 백여 개 타일이 줄을 선다. 자식 타일은 부모 지형이 들어온 뒤에야 고르므로, 단계마다 줄을 다시 선다.
  - paint마다 한도를 늘려도 빨라지지 않았다. paint를 기다리는 일 자체가 시간을 잡았다.
  - 내려받은 타일은 혼합이 끝날 때까지 동시 6개 자리 중 하나를 잡고 있다.
- 결정:
  - `terrainWorkQueue({budgetMs, windowMs = 16})`를 더한다.
  - 한도가 있는 줄은 paint를 기다리지 않는다. 일이 들어오면 지금 창의 한도가 남은 동안 바로 재개하고, 앞 조각이 끝난 뒤에야 다음 것을 재개한다.
  - 한도를 다 쓰면 다음 창까지 기다린다. 한 창이 지형에 쓰는 시간은 한도와 조각 하나(최대 2 ms)를 넘지 않는다.
  - 공용 줄(`yieldTerrainWork`)은 한도가 0이라 전처럼 paint마다 하나다. UAM 지도와 차량 감시 지도는 이 줄을 그대로 쓴다.
  - MUMT 지도(`mumt_scene.js`)만 16 ms마다 4 ms인 줄을 `loadMonitorTerrain`에서 `loadLocalTerrain`으로 넘긴다.
  - MUMT 지도의 타일 캐시는 UAM 균형 프로필과 같은 768로 둔다.
- 한계:
  - 창은 시간으로만 나누며 paint와 맞추지 않는다. 창 경계가 한 프레임 안에 걸치면 그 프레임은 지형에 최대 약 12 ms를 쓸 수 있다.
  - 숨은 탭에서는 브라우저가 타이머를 늦추므로 혼합도 늦어진다.
  - 사용자 화면(원격 데스크톱)의 FPS는 측정하지 않았다.
  - 처음 가는 곳은 여전히 릴레이의 연결 6개를 나눠 쓰는 브이월드 영상과 지형 요청에 묶인다.
- 증거: `data/workspace/logs/runs/20261120T102754Z-mumt-ground-haze/`
