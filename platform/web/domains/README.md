# 웹 도메인 경계

브라우저의 도메인 선택과 화면 활성화 경로를 나누는 자리다. 도메인마다의 화면은 `solutions/`에 있고, 이 폴더에는 도메인을
가르는 공용 코드만 둔다.

| 파일 | 하는 일 |
|---|---|
| `domain_catalog.js` | 도메인별 표시 개체와 자료 설정 범위. 읽은 스냅샷을 필터링할 뿐 원본이나 런타임 상태를 수정하지 않는다 |
| `domain_entry.js` | 준비된 카메라 진입을 선택 화면이 닫힐 때까지 붙잡는다 |
| `workspace_tasks.js` | 솔루션마다의 작업 목록에 보이는 이름, 설명과 묶음 |
| `domain_shell.css` | 도메인 표시와 진입 연출 |

상위 웹 폴더의 `app.js`가 구성 요소를 조립한다. 지도, 창 배치, 공통 렌더링 품질, 지형과 영상 설정은 도메인이 함께 쓴다.

## AAM 화면

`solutions/aam/integrated_operations/ui` 아래에 있다.

| 폴더 | 책임 |
|---|---|
| `cockpit` | 조종석, PFD와 NAV, 수동 조종 표시 및 연결 |
| `operations` | PSU, 버티포트, 조종사와 이해관계자, 공유 운항 절차 |
| `planning` | 항로, 계획 비행과 다수 비행 구성, 비행 기록, 수요와 임무계획 |
| `live_twinning` | 물리 UAM과 트윈 상태, 관측 시험 화면 |
| `prediction` | 예측 화면과 충돌 위험 표시 |
| `analysis` | 운항 분석 화면과 조회 요청 |
| `audio` | UAM 기체와 현장 사운드의 브라우저 연결 |
| `integrated_operations` | 실시간 모니터링 현황과 비행 날씨 |
| `vertiport_studio` | 버티포트 설계 |
| `route_studio` | 항로 설계 |
| `comm_studio` | 통신 범위 분석 |
| `psu_lab` | 관제 규칙 비교 |
| `operational_twin` | 운항 서버 연결 |
| `landing_assist` | 착륙 영상 분석 |

AAM을 고른 뒤에만 운항 환경 갱신, 변경 감시, 재생 예측 갱신, 사운드, 운항 자료 초기 조회를 활성화한다. 항공기와 UAM에 더해
새, 드론 장애물과 인식 결과도 AAM 표시 범위에 포함한다.

## 위성 화면

`solutions/satellite`의 `operations/ui`, `orbit_design/ui`, `verification/ui`에 있다. 위성 화면은 기체 사운드를 만들지 않고,
건물, 공역, 버티포트 이름표와 그 상세 성능 설정을 표시하지 않는다.
