# 정지한 복귀 기체 주변의 착륙 교착 수정 검증

## 문제와 수정 범위

마곡의 FPL000018(UAM0062)과 FPL000003(UAM0007)은 실제로 정지해 있었지만,
선행기의 예약 상태가 `returning`이라는 이유로 후속기의 수평 이탈까지 차단됐다.
관측된 두 기체의 수평 거리는 약 87.35 m였다. 선행기는 후속기의 실제 몸체 때문에
복귀하지 못하고, 후속기는 선행기의 미래 복귀 예약 때문에 이탈하지 못하는 상태다.
FATO가 비어 있다는 사실만으로 이 공중 이동 교착이 해소되지는 않는다.

`digital_twin/simulation/holding_queue.py`의 `transfer_clear`에서 이미 검사한
`vacates_paused_corridor` 결과를 근접 기체 분기에도 적용했다. 정지점에 도달한
복귀 기체의 미래 경로로부터 멀어지는 짧은 수평 이동만 허용한다. 실제 몸체,
명령된 정지점, 잔여 속도, 다른 기체의 이동 경로 및 예약 대기점 검사는 유지한다.
제동 중인 기체, 경로를 가로지르는 이동, 고도 변경, 가상 출발점을 이용한 우회는
예외 대상이 아니다. 수요, 시간표, 시설, FATO 정책과 분리 기준은 바꾸지 않았다.

이 변경은 이미 발생한 분리 침범에서의 교착 복구다. 최초 근접 진입의 예방이나
전체 비행의 안전성을 입증하는 변경으로 간주하지 않는다.

## 시험

새 단위시험은 수정 전 4 FAIL / 10 PASS를 확인한 후 수정했다. 정지한 근접 기체의
발산, 제동과 이동 중인 상대, 가상 위치, 교차, 하강, 긴 우회, 이동 명령의 상호
차단 및 마곡의 실제 수치 재현을 포함한다. 기존 `body` 음성 시험은 발산 자체를
금지하는 대신 실제 몸체를 가로지르는 이동을 금지하도록 바로잡았다.

```powershell
project_support/environment/web_venv/Scripts/python.exe -m pytest `
  project_support/tests/web_live/test_settled_return_escape.py `
  project_support/tests/web_live/test_settled_return_escape_native.py `
  project_support/tests/web_live/test_paused_queue_escape.py `
  project_support/tests/web_live/test_paused_queue_escape_native.py `
  project_support/tests/web_live/test_holding_queue.py `
  project_support/tests/web_live/test_terminal_separation_switch.py `
  project_support/tests/web_live/test_entry_meter_per_fato.py `
  project_support/tests/web_live/test_tick_hot_paths.py `
  -q --tb=short -o junit_family=legacy `
  --junitxml=data/workspace/analysis/landing_stall_20260924/regression_after_restart.xml
```

재시작 후 결합 회귀는 **77 PASS, 0 FAIL, 0 SKIP (16.87초)**다. native 격리 시험은
기체 위치를 덮어쓰지 않고 두 기체를 이륙시켜 정지시킨 뒤 실행했다. 두 관측 순서
모두 선행기 복귀 14.75초, 후속기 이탈 완료 64.75초, 실제 접지 완료 211.75초와
401.0초를 확인했다. 최초 수평 간격 약 84.85 m보다 더 가까워지지 않았다.
이는 최초 120 m 분리 기준을 만족했다는 뜻이 아니다.

독립 최종 코드 검토에서 Critical/Important 지적은 없었다.
`project_support/tests/validation`은 비어 있어 그 경로의 전체 임무 검증은 실행할 수 없다.

## 사용자 실행 복원

- 사용자 승인 후 일반 launcher의 `--restart --no-browser --port 8766`을 사용했다.
  다른 8767 서버와 파일들은 건드리지 않았다.
- 원본 3,761편 / 115대 계획을 CSV 바이트로 보존하고 그대로 복원했다.
  SHA-256: `8f4b52994a8de38a82aabcd238116122c8691016083b93178d333cc9b44d0707`.
- 원본 `8f4b52994a8de38a-98d93a`, 재실행 `8f4b52994a8de38a-4d2d5e`.
  시설 정의와 전체 교통 정책의 동일성을 실제 응답 및 run manifest로 비교했다.
- 원래 배속 6을 유지했다. 기체 강제 이동, 편 삭제, 시설 확대, 슬롯 우회는 하지 않았다.
- 원본 사건 기록은 07:20:19까지 보존했다. 표적 7편 모두 해당 시점까지 접지 기록이 없었다.
- 다중 FATO 동시 운항은 꺼져 있지 않았다. 원본 마곡 06:32:53.9~06:32:56.7에
  F1/F4 동시 이륙, 강남 06:43:43.3~06:43:44.7에 F1 이륙/F2 착륙의 물리 항적이
  겹쳤다. 세 관련 분리 가정과 FATO별 진입 계량 설정은 재실행에서도 유지된다.

증거는 `data/workspace/analysis/landing_stall_20260924/`에 보존한다.
`native_close_pair.xml`은 시험 하니스의 완료 필드 이름을 수정하기 전의 실패 기록이다.
최종 판정은 `regression_after_restart.xml`을 사용한다.

## 실제 착륙 확인

원본에서 멈췄던 **7편 모두 실제 `touchdown` 사건을 확인**했다. 아래 시간은
시뮬레이션 시각이며 계획표의 예정 도착 시각이 아니다.

| 버티포트 | 비행체 | 편 | 실제 접지 | 해당 편 누적 공중 대기 | 게이트 도착 확인 |
| --- | --- | --- | --- | --- | --- |
| 마곡 | UAM0062 | FPL000018 | 06:53:09 | 253.8초 | 06:55:00 |
| 마곡 | UAM0007 | FPL000003 | 06:55:18 | 314.6초 | 06:56:51 |
| 마곡 | UAM0046 | FPL000014 | 06:58:25 | 420.1초 | 07:00:16 |
| 마곡 | UAM0072 | FPL000044 | 07:05:17 | 229.1초 | 07:06:12 |
| 강남 | UAM0095 | FPL000068 | 07:03:35 | 293.3초 | 07:05:37 |
| 강남 | UAM0067 | FPL000088 | 07:05:57 | 125.6초 | 검증 종료 시점 미확인 |
| 강남 | UAM0085 | FPL000046 | 07:06:10 | 366.7초 | 검증 종료 시점 미확인 |

강남 F2의 UAM0067과 F4의 UAM0085는 **07:05:45.4~07:05:55.5에 동시에 수직
착륙 중**이었다. 같은 시각의 native 항적에서 두 기체 모두 `phase=landing`,
`hold=false`이고 고도가 각각 32.4→30.0 m, 47.3→35.3 m로 내려갔다.
이 사례로 이번 재실행에서도 서로 다른 FATO의 동시 착륙이 동작함을 확인했다.

Chrome의 실제 Cesium 화면에서 마곡 06:54:13의 UAM0062 도착 지상 이동과
UAM0007 접근, 강남 07:04:01의 UAM0095 도착 지상 이동을 화면 캡처로 확인했다.
사용자 탭은 재로드하지 않았으며 재접속된 재생 상태와 분석 새로고침을 확인했다.
시뮬레이션은 원본 계획과 배속 6으로 계속 실행해 두었다.

07:08:19 상태는 완료 60편, 공중 대기 6대, native pilot 실패 0이다. 이 수치는
하루 전체 운항 성능을 의미하지 않는다. 마지막 두 강남 편은 접지 후 `gate_in`
상태이며 검증 중 게이트 도착 사건까지는 확인하지 않았다. 정상적인 FATO, 게이트,
지상 이동 자원 대기는 남아 있고 이번 수정은 이를 강제로 우회하지 않는다.

실제 증거:

- `replay_target_landings.json`: 7편 접지와 확인된 5편 게이트 도착 사건.
- `replay_observations.jsonl`: 편별 상태와 진행 중 사건 표본.
- `concurrent_landing_tracks.json`: 강남 두 FATO의 동시 수직 착륙 표본.
- `final_status.json`, `final_vertiports_VP013.json`, `final_vertiports_VP015.json`:
  확인 종료 시점 상태와 시설 응답.
- 전체 새 사건 및 항적: `data/workspace/simulation/scenarios/8f4b52994a8de38a-4d2d5e/`.

## 남은 한계

전체 3,761편의 하루 재실행, 최초 근접 진입 예방, 에너지 적합성, 시설 증설 효과 및
계획 여유 최적화는 검증하지 않았다. 원본과 재실행의 정책 및 계획은 같지만 실시간
진행 간격까지 완전히 같은 결정론적 A/B 실험은 아니므로 대기 감소율을 일반화하지
않는다. 이번 확인 결과는 보고된 정지 예약 교착과 표적 7편의 착륙에 한정한다.
