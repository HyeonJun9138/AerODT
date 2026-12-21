# 2026-12-17 AAM 조종석 계기판을 한 벌로

## 배경

같은 KP-2A 계기판이 두 벌로 구현돼 있었다.

- 드론 비행실과 VehicleTwin 자유 비행: 계기 화면을 캔버스에 칠해 장면 안의 유리에 입히고(`cockpit_displays.js`의 CockpitDisplays, `vdt_panel_displays.js`), 스위치는 비행실이 따로 덧그렸다.
- AAM 지도의 계획 단일 비행과 다수 운항: 화면 요소를 계기판 면에 투영하는 조종석(`domains/uam/cockpit`의 CockpitView, CockpitPanel, CockpitFascia).

스위치 목록, 누를 때의 동작(확대, 다른 창 열기), 카메라 켜는 법, 화면 내용이 모드마다 달랐다. 사용자 요청: 모드마다 따로 만들지 말고 통일, 반응하는 스위치는 옅은 원으로 표시, 누를 때 확대와 다른 GUI 연결은 제거. 화면을 한 벌로 합칠 때의 기준은 지도 조종석 화면으로 사용자가 정했다.

## 결정

1. AAM 기체의 조종석 화면과 스위치는 지도 조종석(CockpitView) 한 벌이다. 드론 비행실과 자유 비행은 같은 CockpitView를 자기 장면의 좌석에 얹어 쓴다(`embedded_cockpit.js`, CockpitView의 `embedded` 옵션). 얹은 조종석은 눈의 위치, 진입 단추, 포인터를 갖지 않고 계기판을 그리고 투영하기만 한다.
2. 드론 비행실은 계기 화면을 칠하지 않는다. `cockpit_displays.js`에는 유리 면의 기하(displayMesh)와 객실 조명(CabinLight)만 남긴다. 비행실의 2D 계기 창은 종전대로 `vdt_panel_displays.js`로 그린다.
3. 스위치의 자리, 이름, 크기는 `digital_twin/visualization/web/cockpit_keys.js` 한 곳에 둔다. 남기는 스위치는 hdg, units, cam, epu, batt, tilt, dim, panel, ap, hover, alt, test다. 화면을 확대하던 키(pfd, nav, map, hsi, back)와 다른 창을 열던 키(wx, psu, env, 비행실의 weather, all)는 없앤다.
4. 스위치와 유리 누름은 그 계기만 움직인다. 유리를 누르면 PFD는 단위, NAV는 지도 방위, 시스템 화면은 다음 쪽(배터리, 카메라, 추진, 틸트)으로 넘어간다. 한 화면 확대는 화면 머리의 확대 단추와 비행실 시점 메뉴의 계기 보기에만 남긴다.
5. 반응하는 스위치는 항상 옅은 원을 두르고 포인터 아래에서 진해진다. 지금 반응할 수 없는 스위치(예: 자동 조종 콘솔이 없는 비행의 ap, hover, alt)는 원이 없다.

## 결과와 한계

- 드론 비행실의 계기 화면은 캔버스 밖의 화면 요소라 비행 녹화 영상과 사진에는 찍히지 않고, 조종간 같은 앞쪽 물체 뒤로 가려지지 않는다(지도 조종석과 같은 성질).
- 얹은 조종석의 계기 층은 비행 화면 안에 잘려 그려지고, 비행실의 자체 패널보다 아래에 놓인다.
- 비행실의 계기 단위 단추와 조종석의 단위 키는 한 설정이다.
- 조종석 외부 카메라는 지도와 같은 SharedViewCamera로 그 장면을 한 번 더 그린다.

## 확인

`data/workspace/logs/runs/20261217-cockpit-switches/tools`의 `drone.mjs`(드론 비행실 kp2a, 자유 비행 vdt), `single.mjs`(계획 단일 비행), `multi.mjs`(다수 운항, 비행 중인 KP-2A)가 같은 `panel_checks.mjs`를 돌린다.
