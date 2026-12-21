# 도메인 카드 그림의 출처

홈의 도메인 카드(`shell/domain_carousel.js`)에 쓰는 3D 모델 렌더다. 첫 세 그림은 같은 자세로
흰 바탕과 검은 바탕에 한 번씩 그린 뒤 두 장의 차이로 배경을 걷어 낸 것이다(2026-11-19).
모델 파일 자체는 여기에 없고, 그림만 있다.

Aircraft의 네 작업 카드는 KP-2A의 같은 시점을 사용한다. 설계실의 `plan.svg`는 동체와 연결익,
로터 위치에 맞춰 그린 설명용 투시도다. 조종 연습실의 `pilot_attitude.svg`와 비행 시뮬레이션실의
`flight_skyline.svg`는 `uam.webp` 뒤에 놓는 자체 제작 계기와 도시 배경이다.

| 파일 | 그린 모델 | 출처와 조건 |
|---|---|---|
| `uam.webp` | KP-2A 비행 리그 | 운영자 자산. `digital_twin/model_library/visual_assets/aircraft/civilian/kp2a/attribution.txt` |
| `satellite.webp` | Landsat 8 | NASA 3D Resources. 출처 표기, 보증·후원 표시 아님. `.../spacecraft/satellites/landsat_8/attribution.txt` |
| `cinema.webp` | 두 개의 필름 릴이 달린 영화 카메라 | Three.js 기본 도형과 재질로 제작한 투명 렌더 |
| `mumt.webp` | UH-60 Black Hawk 1대, Global Hawk 2대 | 아래 |
| `drone.webp` | AeroDT 중형 촬영 드론 | `project_support/tools/visual_assets/build_civilian_drones.py --review`로 만든 투명 렌더 |
| `library.webp` | 원반 셋을 쌓은 자료 저장소(DB) | 모델 파일 없이 도형으로 그린 것. `project_support/tools/visual_assets/render_library_card.cjs`로 그리고 `finish_library_card.py`로 다듬는다. 비행체는 넣지 않는다(2026-11-26 사용자 결정). 2026-12-03부터 Library가 도메인마다 솔루션으로 들어가 홈의 고리에는 쓰이지 않는다 |

`mumt.webp` (2026-11-19 사용자 요청으로 다시 그림: 한국군 헬기처럼 보이는 얼룩 위장, 세 대가 한 편대로):

- 세 대를 한 장면에 놓고 한 번에 그렸다. 헬기가 앞에서 이끌고 무인기 두 대가 뒤 좌우에서 따른다.
  조명과 원근이 하나다. 로터는 여러 각도로 그려 평균해 잔상으로 남겼다.
- 모델과 도장은 사용자의 다른 작업 폴더 `DSS_KU`(`modules/sim/web`)에 준비되어 있던 것을 읽어 썼다.
  그 프로젝트의 표시 코드가 태극 표식과 글자, 무인기의 회색 도장을 입힌다. 헬기의 위장만 이 그림을 위해
  녹색·갈색·흑색 세 색의 큰 무늬로 바꿔 그렸다. 실제 부대의 도장 규격을 따른 것은 아니다.
- UH-60 Black Hawk 표시 모델. 제작자 hashtag3d, <https://3dexport.com/3d-model-uh-60-black-hawk-224215>
  (3DExport item 224215). 3DExport 무료 모델 / Royalty Free 조건
  (<https://help.3dexport.com/item/royalty-free-license/>). CC0나 Creative Commons 자산이 아니다.
  이 출처 표기와 링크를 유지한다. **모델을 단독으로 내려받게 제공하거나 되팔지 않는다.** 그래서 모델
  파일은 이 저장소의 모델 라이브러리(파일을 그대로 내려 주는 경로)에 넣지 않았고 그림만 만들었다.
- Global Hawk. NASA 3D Resources.
  `digital_twin/model_library/visual_assets/aircraft/military/global_hawk/attribution.txt`.
  원래의 기관 표식 대신 위 프로젝트의 회색 도장으로 그렸다. 후원·보증 표시가 아니다.
- 무인기는 그림의 균형을 위해 실제보다 작게(0.34배) 그렸다. 개념을 보이는 그림이며 실제 편대나 크기
  비율이 아니다.
