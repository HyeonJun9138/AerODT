# 버티포트 터미널 부재

데크 아래 여객 터미널 층의 실내와, 건물 바깥의 출입구, 창틀, 관제탑, 조경, 조명 머리, 기둥 받침, 앞마당의 차와 사람과 시설을 이루는 부재 90종이다.
버티포트마다 외곽 모양이 달라 완성된 건물 모델을 둘 수 없으므로, 부재만 Blender로 만들고 배치는 화면 코드가 평면
계획에 맞춰 한다. 승강기와 보안 검색대 문은 보행자 위치에 맞춰 열리며 운항 계산에는 쓰지 않는다. 외부 모델이나 상표는 들어 있지 않다.

## 만드는 순서

```
blender -b -t 1 --factory-startup --python-exit-code 1 -P tools/visual_assets/blender/terminal_kit_parts.py -- models/visual_assets/procedural/terminal_kit/source/parts.glb
python tools/visual_assets/build_terminal_kit.py
python tools/visual_assets/build_terminal_kit.py --check
```

첫 줄은 부재를 만들어 `source/parts.glb`에 고정하고, 둘째 줄은 그 파일과 `../terminal_furniture`의 가구 11종을 묶어
아래 세 파일과 `manifest.json`을 쓴다. 같은 입력이면 바이트까지 같다. `--check`는 쓰지 않고 견주기만 한다.
부재 하나만 볼 때는 첫 줄 끝에 `--shots <폴더> --only <이름>`을 붙인다.

| 파일 | 쓰는 곳 |
| --- | --- |
| `terminal_kit.glb` | 실내. `visualization/web/terminal_kit.js`가 읽고 `terminal_interior.js`가 배치 |
| `visualization/web/vertiport_kit_data.js` | 건물 바깥. `vertiport_kit.js`가 읽고 `vertiport_base.js`, `vertiport_massing.js`가 배치 |
| `visualization/web/vertiport_street_data.js` | 앞마당. `vertiport_forecourt.js`가 읽고 배치 |

## 앞마당

`visualization/web/vertiport_forecourt.js`가 건물 터 안에 보도, 승하차 차로, 택시와 셔틀 자리, 점자 블록, 가로등, 화단,
자전거 거치대, 안내판, 뒤쪽 하역장을 벽 둘레를 따라 놓는다. 바깥으로 넘기는 거리는 벽에서 재고, 땅이 1.3 m 넘게 꺼지는 쪽은
옹벽 위의 마당이 된다. 비탈이 급해 차로를 낼 수 없는 버티포트는 보행 마당만 둔다.

## 좌표와 재질

- 미터, +Y 위, 앞이 +Z, 원점은 바닥 위 배치 기준점. 처마와 천장에 매다는 부재는 원점이 매다는 면이다.
- 실내 꼭짓점은 24바이트: 위치, 법선과 가림 정도, 색과 마감 번호, 간판 그림 좌표. 마감 번호는
  `tools/visual_assets/terminal_kit_finishes.py`에 있고 셰이더가 번호로 금속, 목재, 석재, 유리를 나눈다.
- 바깥 부재는 재질 이름(`frame`, `canopy`, `mast` 등)만 갖고 색은 건물 성격별 색상표에서 받는다. 법선의 길이가 하늘이
  보이는 정도이며 1이면 트인 곳, 짧을수록 구석이다.

## 그리는 방식

- 실내 한 층은 그리기 명령 둘(불투명, 유리)이다. 이름 끝이 `__far`인 부재는 먼 곳에서 대신 그리는 간단한 모양이다.
- 바깥에서 가까이 볼 부재는 `near` 단계로 묶여 건물 중심에서 700 m 안에서만 그려진다. 더 먼 곳에서는 종전의 몸체와
  2.5 km까지의 세부만 남는다.
- 실내 파일을 읽지 못하면 화면은 종전의 도형 실내를 그대로 쓴다.

## 고칠 때

- 늘여 쓰는 부재는 양 끝 모양을 지켜야 한다: `mullion_out` 높이 0.5~1.5 m, `porch_column` 0.6~1.6 m,
  `entrance_bay` 2.62~3.05 m 구간만 늘어난다.
- 닫힌 덩어리와 회전체는 스크립트가 바깥쪽으로 방향을 맞춘다. `tests/web_live/browser/vertiport_kit.test.mjs`가
  감김 방향을 확인한다.
