# 솔루션 카드 그림의 출처

홈의 솔루션 카드(`shell/home.js`)와 로딩 화면에 쓰는 3D 모델 렌더다. 첫 세 그림은 같은 자세로
흰 바탕과 검은 바탕에 한 번씩 그린 뒤 두 장의 차이로 배경을 걷어 낸 것이다(2026-11-19).
모델 파일 자체는 여기에 없고, 그림만 있다.

설계실의 `plan.svg`는 동체와 연결익, 로터 위치에 맞춰 그린 설명용 투시도다. 로딩 화면의 `pilot_attitude.svg`는
자체 제작한 계기 그림이다. 임무 생성의 지도는 `tools/visual_assets/render_operations_map.py`가 그린다.

| 파일 | 그린 모델 | 출처와 조건 |
|---|---|---|
| `uam.webp` | KP-2A 비행 리그 | 운영자 자산. `tools/visual_assets/render_aircraft_views.cjs --views card`로 그린 투명 렌더를 기체에 맞춰 자르고 절반으로 줄였다(2026-12-29). `models/visual_assets/aircraft/civilian/kp2a/attribution.txt` |
| `satellite.webp` | Landsat 8 | NASA 3D Resources. 출처 표기, 보증, 후원 표시 아님. `.../spacecraft/satellites/landsat_8/attribution.txt` |
| `cinema.webp` | 두 개의 필름 릴이 달린 영화 카메라 | Three.js 기본 도형과 재질로 제작한 투명 렌더 |
| `drone.webp` | AeroDT 중형 촬영 드론 | `tools/visual_assets/build_civilian_drones.py --review`로 만든 투명 렌더 |
| `library.webp` | 원반 셋을 쌓은 자료 저장소(DB) | 모델 파일 없이 도형으로 그린 것. `tools/visual_assets/render_library_card.cjs`로 그리고 `finish_library_card.py`로 다듬는다. 비행체는 넣지 않는다(2026-11-26 사용자 결정). 2026-12-03부터 Library가 도메인마다 솔루션으로 들어가 홈에는 쓰이지 않는다 |
