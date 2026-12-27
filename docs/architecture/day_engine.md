# 하루 운항 엔진
다수 운항의 하루를 날리는 C++ 클래스 `aerodt::engine::simulation::ScenarioEngine`을 고치는 사람을 위한 안내다. 빌드 명령, 파일 이름, Python과 같은 답을 내는 산술, 비교 도구는
[C++ 계산](native_calculations.md)에 있다. 따로 적지 않은 파일은 `engine/simulation/` 안에 있다. 헤더는 `include/aerodt/engine/simulation/`, 소스는
`src/`, 바인딩은 `bindings/`다.

## 1. 하는 일과 한 틱의 순서
엔진은 모든 기체의 위치와 비행 단계를 가진다. 0.2초(`kStepSeconds`)마다 각 기체가 지금 무엇을 할 수 있는지 정한다. 판단은 네 좌석에 묻는다. `psu`를 뺀 좌석은 비울 수 있고, 그때는 엔진의 단순한
방식으로 난다.

| 좌석 | 정하는 것 | 프로그램이 앉히는 것 |
|---|---|---|
| `psu` | 이륙과 착륙 허가, 도착 순서, 대기 구역 | `PsuSequencer` |
| `pilots` | 비행 모델의 조종, 주변 교통 회피, 남은 시간 추정 | `ScenarioPilots`(C++ `PilotFleet`) |
| `ground_control` | 지상 이동 경로와 이동 허가 | `VertiportGroundControl` |
| `vertiport_operators` | FATO와 주기장의 점유 보고, 주기장 추천 | `VertiportOperators` |

재생 속도, 화면에 보낼 자료, 기록 파일, 사용자의 조작 권한은 엔진 밖의 일이다. 세션(`solutions/aam/integrated_operations/mission/scenario_session.py`, C++
`played_day.cpp`)이 맡는다. 엔진을 만드는 곳은 세션, `platform/server/physical_uam/`의 `fleet.py`와 `console.py`, `tools/`의 분석 도구다.

**하루 차리기.** `scenario_engine.py`의 `__init__`이 운용 프로파일과 규칙을 검사해 C++ 생성자에 보관시키고, `_use_methods_of_class()`로 바꿔 끼운 메서드를 찾은 뒤
`_set_out()`을 부른다. `_set_out()`은 `ReadPlan`(항로, 비행편, 기체), 운영자와 PSU의 연결, `Reset`(좌석, 주기 위치, 배터리, 기록), `WarmEntryEstimates`(진입
시각 추정 준비)를 차례로 한다. 그 뒤에는 모르는 이름에 값을 쓰면 AttributeError가 난다.

**한 틱.** `scenario_engine_tick.cpp`의 `StepObservations`에 있다. 시각 `time_s`는 이미 새 값이다. 세션은 `AdvancePlayback`(정수 나노초, 0.2초 틱만),
`physical_uam/fleet.py`는 `Advance`(0.2초를 더해 가고 마지막 틱은 짧을 수 있음)로 틱을 돌린다. 시각의 마지막 비트가 달라 하루의 전개도 다를 수 있다.

| 순서 | 일 | 함수와 파일 |
|---|---|---|
| 1 | 시설 보고의 기준 시각을 맞추고 운영자의 보고를 받음 | `monitor->Advance`, `Heartbeat` |
| 2 | 착륙한 기체의 주기장, PSU 요청, 패드 재검토, 남은 시간, 도착 순서, 조종사 지시 | `RefreshPredictions`, `scenario_engine_forecast.cpp` |
| 3 | 직접 조종하는 기체의 요청 | `manual_takeover::AdvanceRequest`, `manual_takeover.cpp` |
| 4 | 배터리와 충전, 하기가 끝난 기체 정리 | `scenario_energy::Advance`, `scenario_energy.cpp` |
| 5 | 출발. 예정 시각이 이른 비행편부터 묻고, 허가와 자원을 모두 얻으면 확정 | `MaybeDepart`, `scenario_engine_dispatch.cpp` |
| 6 | 지상 이동 허가 | `GroundPermissions`, `scenario_engine_ground.cpp` |
| 7 | 지상은 `FlyGround`, 공중은 `FlyNative`가 맡아 접근과 대기를 정하고 조종사에게 이번 틱의 비행을 맡김 | `Fly`, `scenario_engine_flight.cpp` |
| 8 | 조종사의 답을 모두 기다려 위치에 반영 | `ObserveHandedOver`, `scenario_engine_flight.cpp` |
| 9 | 끝나지 않은 비행 허가의 상태와 사유가 달라졌으면 기록 | `AuditClearances`, `scenario_engine_log.cpp` |

2는 `pilots`, 6은 `ground_control`이 있을 때만 돈다. 조종사가 없으면 공중의 각 단계는 계획에 적힌 시간만큼 걸린다. 2, 3, 4, 7은 운항 계획의 기체 순서로 돌며, 앞 기체의 결정을 뒤 기체가 본다.
틱이 시작할 때 주기 중이던 기체와 직접 조종하는 기체는 7에서 건너뛴다. 직접 조종하는 기체의 위치는 세션이 `manual_takeover::Place`로 넣는다.

## 2. 파일
| 파일 | 정하는 것 |
|---|---|
| `scenario_engine.hpp`, `scenario_state.hpp`, `scenario_state.cpp` | 클래스와 상태, `Aircraft`, `Hold` 같은 기록의 모양 |
| `scenario_engine.cpp` | 하루 읽기, 처음으로 되돌리기, 버티포트 조회 |
| `scenario_engine_routes.cpp` | 데크 높이, 주기장 위치, 비행편의 항로 |
| `scenario_engine_log.cpp` | 운영자용 `events`와 개발자용 `diagnostics` |
| `scenario_engine_pads.cpp` | 패드 점유, 지상 경로 제안, 한 대가 더 내려도 되는 수용량 |
| `scenario_engine_dispatch.cpp` | 지금 떠날 기체, 이착륙 패드, 출발 전에 확보할 것, 출발 확정과 취소 |
| `scenario_engine_entry.cpp` | 버티포트 진입 순서와 출발 시각 예약 |
| `scenario_engine_forecast.cpp` | 도착 예측, PSU의 순서, 조종사 지시 |
| `scenario_engine_ground.cpp` | 지상 위치 관측, 택시 경로와 이동 허가 |
| `scenario_engine_carriers.cpp` | 스키드 기체를 옮기는 로봇의 배정 |
| `scenario_engine_flight.cpp` | 공중의 기체. 접근, 대기, 착륙과 조종사의 답 |
| `scenario_engine_hold.cpp` | 조종사가 없는 하루의 대기와 대기 구역이 없을 때의 대기 지점 |
| `scenario_engine_bays.cpp` | 공중 대기 구역의 후보, 예약, 가는 길의 안전 |
| `scenario_engine_queue.cpp` | 대기 구역으로 가기, 머물기, 돌아오기 |
| `scenario_engine_time.cpp` | 착륙까지 남은 시간 |
| `scenario_engine_gates.cpp` | 도착 기체의 주기장 선택과 변경 |
| `scenario_engine_report.cpp` | 화면과 기록에 보이는 행, 요약, 비행편 상세 |
| `scenario_engine_tick.cpp` | 두 시계와 틱의 순서 |
| `fato_assignment.cpp`, `arrival_allocation.cpp` | 출발 전 패드 짝, 비행 중 패드와 주기장 재배정 |
| `reserve_priority.cpp` | 잔량이 부족한 도착편의 우선, 비상 단계와 착륙 양보, 공중에서 기다릴 수 있는 시각의 예측. PSU가 하나를 들고 있다 |
| `deck_order.cpp`, `deck_plan.cpp`, `deck_line.hpp` | 데크 위 공역의 순서. 누가 순서를 기다리고 받았는지, 이륙과 착륙을 한 줄로 세우는 계획과 비용 |
| `flown_way.cpp` | 앞으로 날 두 길이 언제 얼마나 가까워지는지 |
| `scenario_engine_deck.cpp` | 순서 부여와 순서 전의 양보(비켜나기, 멈추기, 감속, 앞선 기체와의 간격) |
| `deck_load.cpp`, `scenario_engine_deck_load.cpp` | 도착할 때 데크가 얼마나 붐비는지와 그에 맞춘 출발 시각 |
| `wait_cycles.cpp`, `scenario_engine_waits.cpp` | 서로 물고 기다리는 고리 찾기와 풀기 |
| `scenario_engine_gate_line.cpp` | 주기장에서 오래 기다린 출발편의 순서 |
| `terminal_visits.cpp`, `scenario_energy.cpp` | 경유편의 주기장 수요, 충전과 에너지 판단 |
| `manual_takeover.cpp`, `manual_procedure.cpp`, `manual_altitude.cpp` | 사람이 한 대를 직접 조종할 때의 절차 |

`scenario_engine_<이름>.cpp`의 메서드는 `bindings/scenario_engine_<이름>.hpp`에서 Python에 내보낸다. 나머지는 `bindings/`의 `scenario_engine.cpp`와
`scenario_state.cpp`에 있다.

## 3. 모르고 어기기 쉬운 규칙
- **기록의 주인.** 둘 이상이 들고 있는 기록은 `std::shared_ptr`다. 새 대기, 새 지시로 넘어갈 때는 새 객체를 놓는다. `*aircraft->hold = ...`로 덮어쓰면 앞의 대기를 들고 있던 쪽의 값까지
  바뀌므로 `aircraft->hold = std::make_shared<Hold>(...)`로 쓴다. 같은 대기가 이어지는 동안의 변화는 그 객체의 필드(`fix`, `separation`)를 고쳐 모두가 보게 한다. 비행 허가, 대기 구역 예약, 진입 예약도 그 자리에서 고친다.
- `aircraft->hold`와 `holds`의 해당 칸은 같은 객체다. 다른 도착 기체는 뒤의 것을 읽으므로 둘을 함께 놓고 함께 지운다.
- 비행 허가(`Permit`)는 기체와 PSU의 표가 함께 가진 한 객체다. 내용이 아니라 포인터로 비교한다.
- `clearance->holding_assignment`는 대기 구역 예약의 사본이다. 예약을 고치면 사본도 새로 만들어 놓는다.
- `aircraft->instruction`은 결정할 때마다 새 객체다. 앞의 지시와 비교해 달라졌을 때 기록을 남긴다.
- 항로(`Route`)는 완성해서 `const`로 넘긴 뒤 고치지 않고, 사본을 고쳐 놓는다. 지상 구간을 바꾸거나 조종사 없는 하루의 대기를 끼운 항로는 `key`가 그대로라서 `key`가 같아도 모양은 다를 수 있다.
- 엔진이 가진 객체(PSU 등)에 `this`를 넘기지 않는다. 엔진보다 오래 남을 수 있어 `EngineLink`나 `StandsQuestion()`으로 묻게 한다.
- **참조의 수명.** 다른 메서드를 부르면 `aircraft->route`, `flight`, `clearance`, `hold`가 바뀔 수 있다. 앞의 것을 계속 쓰려면
  `const RoutePtr route = aircraft->route;`처럼 포인터를 복사하고, 새 값이 필요하면 다시 읽는다. `const auto&`로 받으면 부른 뒤에는 새 항로를 가리킨다. `FlyNative`는
  `EnsureArrivalGate` 뒤에 `route`를 다시 읽는다.
- `OrderedMap`의 `Find`, `At`, `Set`이 준 포인터와 참조는 새 키가 들어오면 못 쓴다. 값인 `shared_ptr`를 복사해 둔다. 돌면서 키를 넣을 때는 `Keys()`로 돈다.
- **예약과 취소.** 출발을 살피는 동안 떠날 수 있는 비행편의 목록을 한 번 만들어 함께 쓴다. 진입 예약을 넣거나 고친 뒤, 기체의 `next_flight`를 바꾼 뒤에는 `ForgetReadyDepartures()`를
  부른다. 빠뜨리면 뒤의 기체가 낡은 목록으로 판단한다. Python에서는 `engine._dispatch_revised(aircraft)`다.
- 출발을 확정하면 지상 관측(`dispatch_ground`)과 주기장 수급(`dispatch->parking`)도 새로 만든다. `CommitDeparture`가 본보기다.
- 남은 시간의 답은 한 틱 동안 `remaining_times`에 두고 다시 쓴다. 남은 시간 계산이 새 값을 읽게 되면 그 값을 `RemainingQuestion`에 더한다.
- **없는 값.** 없음, `false`, 0은 서로 다르다. 없을 수 있는 값은 `std::optional`, 없을 수 있는 부분은 `PartPtr`다. 엔진에 상태를 더하면 `Reset()`에서도 처음 값으로 되돌리고 `flown_twice`로 확인한다.
- **무한대와 NaN.** `GroundHeightAt`은 높이를 모를 때 부른 쪽이 준 값을 돌려준다. 대기 구역과 분리 기동의 안전 확인은 지형 자료가 있을 때 무한대를 주어, 높이를 모르는 곳을 막힌 곳으로 본다. NaN과의 비교는 모두 거짓이므로 `!(a < b)`를
  `a >= b`로 바꾸면 답이 달라진다. 출발과 도착의 간격 계산은 시간이 유한하지 않으면 안전을 확인하지 못한 것으로 답한다.
- **순서.** 표의 순서는 답의 일부다. `fleet`은 누가 먼저 묻는지, `entry_forecasts`는 누가 먼저 들어가는지 정한다. 지웠다 다시 넣은 칸은 맨 뒤로 간다.
- 실수를 더하고 곱하는 순서와 괄호를 바꾸지 않는다. 마지막 비트의 차이가 뒤의 비행편 순서까지 바꿀 수 있다.
- **예외.** 틱 중간에 예외가 나도 그때까지 한 일은 남는다. 실패할 수 있는 일을 먼저 하고 기록을 나중에 고친다. `FlyNative`와 `ObserveHandedOver`는 RuntimeError,
  ValueError, OSError에 해당하는 것만 그 기체의 고장(`NativeFailed`)으로 받는다.
- **스레드.** 하루는 한 번에 한 스레드만 진행한다. 그동안 다른 스레드가 엔진에 물으면 `another thread is advancing this day` 오류가 난다. 세션의 메서드를 거치면 세션의 잠금을 지킨다.
  잠금 밖으로는 사본만 내보낸다(C++ `Fleet()`, Python `foundation/plain.py`의 `plain(값)`).
- 틱에서 여러 스레드로 도는 것은 조종사의 비행 물리뿐이고, 답은 맡긴 순서대로 받는다. 엔진의 결정은 스레드로 나누지 않는다.

## 4. Python이 끼워 넣을 수 있는 것
`engine._python_parts()`가 지금 Python에 묻는 부분을 알려 준다. 비어 있으면 틱이 Python의 잠금을 잡지 않는다. 하나라도 있으면 비행 물리를 기다릴 때 말고는 잠금을 쥐고 날아 다른 Python
작업과 시간을 나눈다.
- 좌석: 생성자 인자 `pilots`, `ground_control`, `vertiport_operators`, `sequencer`(엔진에서는 `psu`). `sequencer`에는 `PsuSequencer`나 그 파생 클래스만 들어가고, 다른 객체는 TypeError가 난다.
- 지형과 건물: 생성자 인자 `elevation`, `obstacles`. 건물 없음(`None`)과 빈 건물 목록은 다르게 난다.
- 규칙: 생성자 인자 `policy`. PSU는 만들 때 사본을 가지므로 새 규칙은 새 하루에 넣는다.
- 메서드: 하루를 만들기 전에는 클래스에, 만든 뒤에는 객체에 함수를 놓는다. 아래 58개만 되고 나머지는 `cannot be replaced`라는 AttributeError가 난다. 본보기는 `tests/web_live/test_study_of_a_day.py`다.
  - 하루, 시계, 항로: `advance_playback`, `_step`, `_step_observations`, `close`, `_layout`, `_ground_height`, `_stand_place`,
    `route`, `_build_route`, `_warm_entry_estimates`
  - 기록, 보고: `_record`, `_audit_clearances`, `states`, `_state`, `summary`, `flight_detail`
  - 패드: `_active_pad_owner`, `_commit_final_arrival`, `_release_pads_by_owner`, `_pending_departure_ids`,
    `_departure_ground_proposals`, `_arrival_ground_proposals`, `_arrival_departure_capacity`
  - 출발, 진입: `_departure_blockers`, `_select_fatos`, `_departure_options`, `_prepare_departure`, `_preview_arrival_entry`,
    `_meter_arrival_entry`
  - 예측, 남은 시간: `_refresh_predictions`, `_ask_psu`, `_review_arrival_allocation`, `_at_final_gate`, `_remaining_native`,
    `_compute_remaining_native`, `_route_leg_eta`
  - 지상, 비행: `_ground_xy`, `_ground_observations_now`, `_pushback_fits`, `_fly`, `_observe_native`, `_native_failed`, `_arrive`
  - 대기: `_build_waiting_route`, `_near_queue_entry`, `_queue_anchor`, `_arrival_queue_rank`, `_holding_leg_clear`,
    `_holding_places`, `_queue_candidates`, `_queue_instruction`, `_queue_observations`, `_queue_transfer_clear`, `_queue_return_clear`
  - 주기장: `_arrival_entry_route`, `_gate_path_blockers`, `_assign_landed_gates`, `_ensure_arrival_gate`

**연구용 스크립트.** 엔진과 조종사가 돌려주는 기록과 목록은 사전과 목록처럼 읽히고 `json.dumps`도 그대로 받는다. `isinstance(값, dict)`만 받지 않으므로
그런 곳에는 `plain(값)`을 쓴다(`foundation/plain.py`). 12월 24일 교통 흐름 보고서의 도구는 고치지 않고 돌며 결과도 같다.

**메서드 하나를 더 열기.** `scenario_engine.hpp`에서 `virtual`로 바꾸고, `replaceable_engine.hpp`의 `Method`와 `methods`에 같은 순서로 더하고 override를
쓴다. 묶음의 바인딩 헤더에서는 `DefineReplaceable`로 묶는다. `.def`로 묶으면 바꿔 끼운 함수가 원래 메서드를 부를 때 자기 자신을 끝없이 부른다. 람다로 직접 쓴 바인딩에는 `RememberReplaceable`과 `Asked`를 쓴다(본보기는 `advance_playback`). C++에서는 `Remaining(aircraft)`처럼
클래스 이름 없이 불러야 바꾼 함수가 불린다.

**다른 조종사나 운영자.** 좌석이 답할 메서드는 `engine/contracts/role_seats.py`(Python)와 `engine/contracts/include/`의 `pilot_seat.hpp`,
`ground_control_seat.hpp`, `vertiport_operator_seat.hpp`(C++)에 있다.
- Python 객체는 그대로 넣는다. 어댑터(`python_pilot_seat.cpp`, `vertiport_seats.cpp`)가 메서드를 부른다. 조종사에게 `submit`, `separation_candidates`
  같은 메서드가 없으면 `Abilities()`가 그렇게 답하고 엔진은 그 기능 없이 난다. 빠져도 되는 메서드의 Python 이름은 `python_pilot_seat.cpp`의 `Abilities()`에 모두 있다. `submit`이 없으면 기체를 한 대씩 날리고 바로 반영한다.
- C++ 좌석은 `contracts::PilotSeat`나 `contracts::VertiportOperatorSeat`를 상속해 바인딩한다. 그 객체를 그대로 넣거나, `foundation/native_seat.py`의 `passes_on`을 붙인 Python 클래스의
  `native_seat`에 둔다. 엔진은 어댑터 없이 직접 부르고, 그 Python 클래스의 메서드를 누가 바꾸면 Python을 거쳐 부른다.
- 화면에서 돌리는 하루는 `scenario_session.py`가 좌석을 고른다. 조종사는 `pilots_factory`, 운영자는 `VertiportOperators(records)`로 만드는 두 곳이다.

## 5. 규칙을 더하거나 고칠 때
1. 2절의 표에서 파일을 찾는다. 허가와 도착 순서는 `psu_sequencing*.cpp`, 회피와 접근 요청은 조종사 쪽 `traffic_awareness.cpp`, 이륙 직전 충돌 예측은 `departure_conflict.cpp`다.
2. 조절할 수 있는 값이면 `decision_policy.hpp`의 구조체, `bindings/`의 `decision_policy.cpp`, 기본값과 설명이 있는 `decision_policy.py`에 함께 더한다.
   PSU의 이착륙 간격과 대기 한도처럼 `PsuSequencer`가 읽는 값은 `pad_timeline.hpp`의 `Tuning`과 `psu_sequencing.cpp`의 `TuningOf`에도 더한다.
3. 고친 규칙의 시험을 쓴다. 자리는 `tests/web_live/`이고, 짧은 하루를 만드는 틀은 `test_scenario_engine.py`의 `engine_of`에 있다. 동작을 바꾸는 수정이면 이 시험이 먼저다.
4. 앞의 버전을 다른 폴더에 꺼내 빌드하고([C++ 계산](native_calculations.md) 3절) 아래를 차례로 돌린다.
```powershell
$python = ".\data\workspace\environment\web_venv\Scripts\python.exe"; $env:AERODT_REFERENCE = 'C:\AerODT_before'
$env:AERODT_REAL_DAY = 'D:\real_day'      # day107.csv, vertiports.json, routes.json. 앞 버전의 결과도 여기에 남는다
& $python tools/build_calculation.py --all --jobs 12
& $python tools/build_calculation.py --all --portable
& $python tests/native_parity/day.py example --minutes 30 --fly-both
& $python -m pytest -q tests/native_parity/test_recorded_day.py (git grep -l scenario_engine -- "tests/web_live/*.py")
& $python tests/native_parity/session_day.py example --fly-both
```

`day.py`는 앞 버전의 결과를 `AERODT_REAL_DAY`의 `reference/`에 폴더 이름으로 구별해 두고 다음에 그대로 쓴다. 같은 폴더의 앞 버전을 바꿨으면 그 하루의 파일을 먼저 지운다. `--fly-both`는 그 자리에서
다시 날리기만 하고, 남은 결과가 더 길거나 같으면 바꾸지 않는다. `days/`의 파일에 `SCHEDULE = 'real'`이 있는 하루(`real`로 시작하는 것과 `as_the_program` 등)는 107대의 실제 운항 자료가 있어야 하며, 그 자료는 저장소에 없다. `python tests/native_parity/day.py --list`가 모든 하루를 설명한다.

| 고친 곳 | 볼 하루 |
|---|---|
| 하루 차리기, 되돌리기, 시계 | `example`, `no_seats`, `no_operators`, `flown_twice`, `other_clock` |
| 항로, 기록 | `broken_plan`, `broken_plan_physical`, `real_terrain`, `as_the_program` |
| 패드, 주기장, 출발, 진입 | `long_queues`, `real_closed_pads`, `real_early_gates`, `real_strict_early_gates`, `real_low_battery` |
| 지상, 비행, 대기 | `failing_seats`, `real_rotations`, `rehearsal_waits`, `example_physical`, `real_physical`, `real_terrain`, `real_hand_flown` |
| 직접 조종, 기록의 주인 | `by_hand`, `careless_pilots`, `real_hand_flown`과 시험 `test_record_identity.py` |

동작을 바꾸지 않은 정리는 모두 `equal`이어야 한다. 동작을 바꿨으면 처음 달라진 틱이 뜻한 곳인지 본다. 그 뒤 `records/days/`에 답이 있는 하루는 `day.py <하루> --record --reference .`로
`tests/native_parity/records/days/`의 답을 새로 적는다. `--record`도 남아 있는 결과를 쓰므로 `reference/`에 있는 그 하루의 파일을 먼저 지운다.

## 6. 속도
107대의 실제 하루에서 30분 뒤부터 잰 300틱의 중앙값은 비행 모델이 없으면 0.14 ms(13대 비행 중), 있으면 2.0 ms(25대 비행 중)다(2026-12-27, 다른 일을 멈춘 i9-14900K). 앞의 것이
결정과 기록의 비용이고, 뒤의 것은 대부분 비행 물리다. 컴퓨터가 바쁘면 값이 몇 배 커지므로, 고치기 전과 뒤를 같은 컴퓨터에서 이어서 재어 비교한다. 저장소 최상위에서 돌리며, 비행 모델까지 재려면
`physical=True`로 바꾼다. 여러 하루가 바쁜 Python 스레드 옆에서 속도를 지키는지는 `AERODT_MEASURE=1`을 주고 `tests/web_live/test_day_speed.py`로 잰다.
```python
import sys, timeit; sys.path.insert(0, 'tests/native_parity'); import real_day
engine = real_day.engine_of(real_day.use('.'), physical=False); engine.advance_playback(engine.opens_s + 1800.)
spent = sorted(timeit.repeat(lambda: engine.advance_playback(engine.time_s + .2), number=1, repeat=300))
print(spent[150] * 1000., 'ms', engine._python_parts())
```

## 7. 데크 순서와 양보
이륙과 착륙이 서로 어떻게 기다리는지는 `scenario_engine_deck.cpp`에 있다. 정한 까닭은 [데크 위 공역의 순서와 양보](../adr/20261227_turn_over_the_deck.md)에 있다. `SharesDeckAir()`가
참인 하루에만 돈다. 거짓이면 PSU의 시간 칸과 패드 간격만으로 난다.

**앞으로 날 길.** `Foresee`가 조종사에게 항로를 주고 시각이 붙은 길(`FlownWay`)을 받는다. 계산은 `solutions/aam/integrated_operations/mission/src/flown_path.cpp`에 있고 `route_pilot.cpp`의 규칙을
되풀이한다. 조종사가 나는 방식을 바꾸면 이 파일도 함께 바꾸고 실제 비행과 비교한다. `GoesOn`은 지금 하던 대로 갈 때의 길, `Released`는 순서를 받았을 때의 길, `Stops`는 지금 멈출 때의 길이다. 다른 기체에 보이는 길은 `SeenFromOthers`가
정한다. 로터로 천천히 날며 양보하는 기체는 그동안 서 있다가 가는 것으로 본다.
`GapBetween`은 두 길을 비교해, 한쪽이 얼마나 늦게 가면 떨어지는지 초로 답한다.

**순서.** `DeckBlockers`가 차례를 답한다. 버티포트마다 많아야 1초에 한 번 `PlanDeckAt`으로 새로 계획하고, `LookOverDeck`이 그때 상관있는 움직임을 셋으로 나눈다. 순서를 기다리는 편(`jobs`), 순서를 받아 정해진 편(`settled`), 대기 장소로 가거나 지나가는
편(`coming`)이다. 계획은 `jobs`의 순서를 정하고, 각 편이 기다리는 상대를 `Port::keeps`에 남긴다. 빈 칸이면 그 편의 차례다. 출발편은 `DepartureMergeClear`에서, 도착편은 `Fly`에서 차례를 묻고
받으면 `Leave`나 `Finish`로 알린다. 묻는 편은 틱마다 다시 물어야 한다. 1.5초 동안 묻지 않으면 기다리지 않는 것으로 본다. 내려오던 편의 패드가 닫히면 `GiveTurnBack`이 순서를 거두고 `ReviewArrival`이 다른 패드를 찾는다. 내려도 되는지는 `PadTakes` 한곳에서 답한다.

**양보.** 차례가 아닌 도착편은 `StopsBefore`와 `StopsOnItsWay`가 멈출 자리를, `GoesAside`와 `BayAside`가 대기 장소로 곧게 갈지를, `PaceFor`가 감속을 정한다. 멈춰도 가도
가까워지면 `PlaceBeside`가 옆의 빈 자리를 찾는다. 같은 길의 앞뒤에서는 뒤의 기체만 움직인다. `FollowsAt`이 따라가도 되는 속도를 답하고, 그 속도로 줄일 수 없으면 `ComesPastAt`이 항로 오른쪽으로 지나가게 한다. 조종사가 스스로 오른쪽으로 비키려 할 때는 `MovesIntoTheWay`가 두 길을 따라 재서 막는다. 지나가기 전에 자기 접근이 시작되면 `StopsBehind`가 그 뒤에 멈추게 한다. 멈추는 것보다 접근을 이어 가는 편이 먼저 느려지면 `SlowsBetter`가 접근을 택한다. 오래 기다린 이륙편에 길을 내주는 동안에는 `LetsGo`가 그 편의 길을 함께 본다. 서로 겹치지 않게 물어보는 순서는 `Fly`에
있다. 판단은 1초 동안 `DeckOrder::Stop`에 남으므로, 새 규칙은 앞의 판단을 이어 갈지 먼저 정한다. 이어 가지 않으면 멈추고 가기를 되풀이한다.

**출발 시각.** `PreviewArrivalEntry`가 도착할 때 데크에서 기다릴 시간을 예측해 출발을 늦춘다. 데크의 움직임은 `ComingOver`가 모으고 `deck_load.cpp`가 기다릴 시간을 센다. 떠날 시각이 된 편은 목적지 주기장에 서 있는 출발편을 세지 않는다. 세면 주기장이 가득 찬 두 버티포트의 편이 서로 먼저 떠나기를 기다린다. 자리를 맞바꾸며 함께 떠나는 편(`leaves_together`)도 서로 세지 않는다. `WaitsOnItsPad`는 지금 주기장을 떠나면
패드에서 얼마나 서 있을지 답한다. `TakesOtherPad`는 떠나기 전에 목적지의 다른 착륙장이 더 나은지 5초마다 다시 본다.

**고칠 때.** 한 쌍만 보고 고친 규칙이 하루 전체에서는 기다림을 늘리는 일이 많다. 서울과 울산의 하루를 통째로 날려 출발 지연, 공중 대기, 이격 미달, 가장 낮은 잔량을 함께 비교한다.
