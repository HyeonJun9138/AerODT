# UAM 플랫폼 개편 1차 검증

2026-11-18. 브랜치 `claude/uam-restructure`. 결정은
[ADR 20261118](../adr/20261118_uam_platform_restructure.md).

## 바뀐 것

| 영역 | 내용 | 동작 변화 |
|---|---|---|
| 기록 | 9월 30일 이후 미커밋 작업을 영역별 네 커밋으로 정리(`f460422`~`8cd767d`). 개인 경로 두 곳은 환경 변수로 바꿈 | 없음 |
| 규칙 | 루트·웹 `AGENTS.md`, ADR, `BOUNDARIES.md`, README. 개발 로그를 최근분과 보관본으로 분리 | 없음 |
| 모듈·솔루션 | `user_application/solutions/`의 모듈 명세 21개(의존 선언 `requires` 포함)와 솔루션 명세 5개, 읽기 전용 `GET /api/v1/solutions` | 새 경로 추가 |
| 역할 자리 | `digital_twin/contracts/role_seats.py` Protocol 네 개(PSU, PIC, VP 지상, VP 자원) | 없음(선언만) |
| Mission Model | `Phase`, `Route`, `_bearing`을 `scenario_engine.py`에서 `mission_phases.py`로 옮김. 엔진은 같은 이름을 다시 내보냄 | 없음(전후 지문 동일) |
| 납품 묶음 | `project_support/tools/export_solution.py`: 명세의 `requires`를 따라 묶고 격리 import로 확인 | 도구 추가 |
| 디자인 시스템 | `design_system/` 토큰(밝은·어두운), 공용 부품, 테마 전환, 어두운 바탕용 로고 | 화면 |
| 화면 셸 | 입장(은색 도착, 두 테마) → 홈(솔루션 카드) → 작업공간(솔루션 단계 rail), 준비 중 화면, 주소 진입 | 화면 |
| 이전 패널 | 색 리터럴 1,402종(패널 자체 색 변수 6개 포함)을 `var(--lt-…, 원래 색)`으로 감쌈. 어두운 테마는 그대로, 밝은 테마는 `light_legacy.css`와 손으로 쓴 `legacy_overrides.css` | 밝은 테마만 |

## 시험

| 묶음 | 기준선(개편 전) | 개편 후 | 판정 |
|---|---|---|---|
| 브라우저(node --test) | 2,603개 중 9 실패 | 2,612개 중 9 실패 | 실패 이름 9개가 기준선과 동일. 새 시험 3파일 추가, 환영 화면 시험 1파일은 홈 시험으로 대체 |
| Python 통합 | `commentjson` 없어 구조 시험 수집 오류, 나머지 19 실패 | 같음 | 실패 이름 19개 동일(개편 전 커밋의 별도 작업 트리에서 대조). 구조 시험은 `python_venv`로 전후 모두 PASS |
| Python 통합(최종 재실행) | 19 실패, 63 통과 | 19 실패, 103 통과 | 실패 이름 19개 동일. 늘어난 40개는 아래 새 시험 |
| Python 새 시험 | 없음 | 모듈 경계 25, 역할 자리 8, 솔루션 조회 5, 묶음 2 | 모두 PASS |
| Python web_live | 아래 참고 | 아래 참고 | 대조한 범위 안에서 새 실패 없음 |
| UAM 임무 검증(`tests/validation`) | 실행하지 않음 | 32 통과, 1 실패 | 아래 참고 |

web_live는 TCP를 쓰는 두 시험이 멈춰 한 번에 돌지 않는다.
`test_twinning_test.py::test_tcp_fragmented_combined_invalid_and_shutdown`은 개편 전후 모두 멈췄다(asyncio TCP).
`test_full_app_test_pose_does_not_enter_live_world_and_shutdown_closes_tcp`도 개편 후 5분 제한에 걸렸고, 개편 전
커밋의 작업 트리에서도 150초 제한 안에 끝나지 않았다. 두 시험을 빼고 두 구간으로 나눠 돌렸다.

- 앞 구간(`test_twinning_test.py` 앞까지): 개편 전 1,985 통과·34 실패·24 건너뜀(멈춘 지점까지), 개편 후에도
  34 실패. 개편 전 실행의 진행 표시에서 실패 34개의 순번이 개편 후 실패 34개의 순번과 모두 같다(같은 시험).
  Mission Model 분리 뒤에 이 구간을 다시 돌려 시험별 결과가 하나도 바뀌지 않았음을 확인했다(34 실패,
  1,983 통과, 25 건너뜀. 수가 다른 것은 `test_twinning_test.py`를 이 구간에서 뺐기 때문이다).
  실패 34개를 파일별로 세면 `test_ordered_approach_native` 12, `test_right_lane_guidance` 5,
  `test_satellite_view_scope` 5, `test_approach_separation_native` 3, 그리고 `test_terminal_capture_native`,
  `test_shared_flight_guidance`, `test_predictive_operations`, `test_multi_fato_native`, `test_mission_separation`,
  `test_manual_altitude_datum`, `test_kp2a_exterior_lod`, `test_decision_policy`, `test_day_freeze` 각 1이다.
  원인은 이번에 조사하지 않았다.
- 뒤 구간(`test_twinning_test.py`부터 끝까지, 분리 뒤 실행): 449 통과, 1 실패, 33 건너뜀. 실패
  `test_vworld_tile_records.py::test_a_full_cache_does_not_rescan_the_directory_on_every_write`는 개편 전
  커밋의 작업 트리에서도 같은 이름으로 실패한다.

UAM 임무 검증의 실패 1개는
`test_conventional1600_manual_native.py::test_wing_ap_engage_disengage_preserves_state_and_respects_model_speed`
(속도 79.96 m/s가 한계 55.25 m/s를 넘음)이다. 이 시험이 읽는 것은 10월 7일에 빌드한
`project_support/build/front_tilt/bin/Release/aerodt_uam_manual_conventional1600.dll`과 conventional1600 모델
패키지, 시험 파일, 그리고 `communication/python`의 `manual_runtime`·`native_pilot`이며, 모두 개편 브랜치에서
바뀌지 않았다(`git diff 8cd767d..HEAD`에 해당 경로 없음).
개편 전 상태에서 이 묶음을 돌린 기록은 없어 전후 대조는 하지 못했다. 네이티브 재빌드는 하지 않았다.

## 운항 지문

`project_support/tools/scenario_fingerprint.py --hours 1.5`: 서울 예시 시설·항로·일정을 조종사 풀 없이
(운동학 모드) 1.5시간 진행하며 5분마다 사건과 요약을 해시한다.

| 구간 | 개편 전(`8cd767d` 작업 트리) | 개편 후 | 사건 수 | 소요 |
|---|---|---|---|---|
| 15분(3 구간) | `58db953a…01c2` | `58db953a…01c2` | 24,964 | 148초 |
| 1.5시간(18 구간) | `62d0e46a…91ae` | `62d0e46a…91ae` | 33,407 | 약 20분 |

두 구간 모두 해시와 사건 수가 같다. 원본 출력은
`data/workspace/logs/runs/20261118T080325Z-restructure-baseline/fingerprint_*.json`.
이와 별도로, `scenario_engine.py`에서 지운 125줄(두 덩어리)이 `mission_phases.py`에 글자 그대로 있음을
diff에서 기계적으로 대조했다. 엔진에 더한 것은 주석 두 줄과 다시 내보내는 import 한 줄이다.

범위: 조종사 풀 없는 운동학 모드, 서울 예시 한 벌, 1.5시간까지다. 네이티브 조종사 풀을 붙인 실행과
하루 전체는 비교하지 않았다.

## 실제 화면

`project_support/tools/web_visualization/shell_screens.mjs`로 별도 포트(18850)의 서버를 헤드리스 Edge에서
열어, 1280×720 어두운·밝은 테마와 1920×1080 어두운 테마로 32장을 찍었다. POST 등 쓰기 요청(회차마다 12~14건)은
페이지 밖으로 나가지 않게 막았다. 페이지 오류 0, 콘솔 오류 0. 내장 브라우저에서도 같은 흐름을 눌러 보았다
(홈 → 설계·분석 → 비행·운항 → 실행 비교(준비 중) → 홈 → 운용 트윈, 주소 `#/satellite/satellite_observation`
직접 진입, 테마 전환).

캡처는 네 번 찍었고 매번 32장, 페이지 오류 0, 콘솔 오류 0이다.

| 캡처 | 폴더(`data/workspace/logs/runs/`) | 그 사이에 고친 것 |
|---|---|---|
| 1차 | `20261118T083533Z-shell-screens` | 처음 상태 |
| 2차 | `20261118T084922Z-shell-screens-final` | rail이 720 px 높이에 다 들어감, 저작권 띠와 버티포트 편집기의 밝은 테마 색 |
| 3차 | `20261118T090126Z-shell-screens-final2` | 운항 분석·실시간 상태의 흐린 글자를 문서 규칙으로 보정(반영되지 않음을 여기서 확인) |
| 4차(최종) | `20261118T090704Z-shell-screens-final3` | 같은 글자를 상속되는 변수로 보정. 두 패널에서 읽힘을 확인 |

3차에서 드러난 것: 운항 분석과 실시간 상태 패널은 섀도 트리 안에 그려져, 문서 쪽에서 패널 뿌리를 겨냥한
밝은 테마 규칙이 닿지 않는다. 패널이 자기 뿌리에 정의하는 색 변수 여섯 개(`--oa-*`, `--lt-mint`·`--lt-muted`·
`--lt-line`)를 변환 도구가 다른 리터럴처럼 감싸게 해, 밝은 값이 `:root`에서 상속으로 들어가게 했다.
어두운 테마는 변수가 정의되지 않아 원래 리터럴을 쓴다(`legacy_light_theme.py --check` 통과).

눈으로 본 장면: 입장, 홈(두 테마), 홈 카드 올림, 설계·분석의 환경·시설, 비행·운항, 역할 좌석, 운항 분석,
실행 비교(준비 중), 라이브러리, 운용 트윈의 실시간 상태. 1920×1080은 어두운 테마만 찍었다.

## 남은 위험

- 밝은 테마의 이전 패널은 자동 대응 색이다. 주요 패널(비행·운항, 역할 좌석, 운항 분석, 실시간 상태)은
  읽히지만, 모든 패널과 상태 조합을 눈으로 확인하지는 않았다. 다른 패널에도 섀도 트리 안에서 자기 색
  변수를 정의하는 곳이 있으면 같은 문제가 남아 있을 수 있다. 조종석 계기와 기체 카메라는 의도적으로
  어두운 채로 둔다.
- 테마 전환은 rail의 "화면" 버튼과 홈에 있다. 설정 창 안에는 없다.
- 시나리오 열기 단계(솔루션 → 시나리오 선택)는 아직 없다. 솔루션을 고르면 바로 작업공간이다.
- 역할 판단 코드의 `ai_pnp/role_agents` 이동, 폴더 이름 변경, 외부 역할 프로토콜, `/api/v1` 이전과 인증은
  하지 않았다. 남은 경계 위반은 모듈 명세의 `known_violations`에 있다(런타임 11, 역할 자리 2).
- UAM 임무 검증은 33개 중 1개가 실패한다(위 시험 절). 10월 7일 빌드한 DLL과 현재 모델 패키지의 조합에서
  나는 실패로 보이나 원인을 조사하지 않았고 네이티브를 다시 빌드하지 않았다.
- 완료 판단 기준(임무 검증 전부 통과와 실제 Cesium 실행 증거) 중 화면 증거는 헤드리스 캡처로 갖췄지만,
  임무 검증이 전부 통과한 상태는 아니다. 이 개편은 비행 코드를 바꾸지 않았다.
- 사용자의 운용 서버(8766)에서는 확인하지 않았다. 검증은 별도 포트 18850의 서버에서 했다.
