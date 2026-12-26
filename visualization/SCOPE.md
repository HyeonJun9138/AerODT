# Visualization 경계

현재 시각화 구현은 `visualization/web`의 CesiumJS 모듈이다. Web
Dashboard가 불변 snapshot을 브라우저 전송 형식으로 조립하고, 시각화는 그 값을
읽어 기체, 위성, 항로, 버티포트와 지형을 표현한다. 시각화 코드는 물리 상태를
소유하거나 simulation tick을 실행하지 않는다.

지도는 FABDEM 맨땅 지형으로 열리고, 그 범위 밖은 Cesium World Terrain을 쓴다.
저장소에는 화면 표시용으로 변환한 지형 두 벌이 있고, 설정의 지형 자료에서 고른다.

- `data/workspace/terrain/fabdem_v1_2`: 건물과 숲을 걷어 낸 남한 지형(FABDEM)
- `data/workspace/terrain/conditioned_urban_riverside_20260921`: 공항, 수면, 도시와 하천 주변의 요철을 고른 지형(SRTM)

두 지형의 출처와 이용 조건은 루트 [README](../README.md#지도와-모델-자료)에 있다. 이용자가
따로 준비한 지형은 `data/workspace/terrain/user_dem`에 놓으면 `로컬 DEM`으로 쓴다.
원본 DEM, 카메라 픽셀, 실행 로그와 공급자 캐시는 로컬 자료이며 저장소에 넣지 않는다.
