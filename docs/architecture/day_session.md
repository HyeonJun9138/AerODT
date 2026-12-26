# 재생 중인 하루

비행계획 하나를 불러와 재생하는 하루와, 그것을 보고 조작하는 쪽 사이의 구조다. 하루를 계산하는 엔진(`ScenarioEngine`)은 [하루 운항 엔진](day_engine.md), C++ 계산의
공통 규칙은 [C++ 계산](native_calculations.md)에 있다. 아래의 소스는 따로 적지 않으면 `solutions/aam/integrated_operations/mission`에 있고, 헤더는 그 안의 `include/aerodt/solutions/aam/mission`에 있다.

## 1. 구성과 흐름

| 부분 | 소스 | 맡은 일 |
|---|---|---|
| `ScenarioSession` | `scenario_session.py` | 명령(불러오기, 재생, 정지, 배속), 제어권, 상태 글, 다음 날 계획, 파일 내보내기 |
| `PlayedDay` | `played_day.cpp`, `played_day_thread.cpp`, `played_day_by_hand.cpp` | 시계, 틱, 하루의 스레드, 화면에 줄 결과, 수동 조종 |
| `SessionFace` | `bindings/played_day.cpp` | `PlayedDay`를 Python에 잇는 클래스. `ScenarioSession`이 상속한다 |
| `NativeDayEngine` | `scenario_day_engine.cpp`, `bindings/native_day_engine.hpp` | 하루가 엔진에 묻는 것 전부 |
| `FleetFrame` | `fleet_frame.cpp` | 한 순간의 전체 기체. 만든 뒤에는 바뀌지 않아 어느 스레드나 읽는다 |
| 패널 | `day_panels_flights.cpp`, `day_panels_passengers.cpp`, `day_panels_vertiports.cpp` | 화면이 묻는 답(기체, 승객, 버티포트, 조종사) |
| `DayRecorder` | `day_recorder.cpp`, `line_file.cpp`, `bindings/recorder_face.hpp` | 항적, 이벤트, 진단 파일과 기체 사이 거리 |
| `PilotMailbox` | `pilot_mailbox.cpp` | 조종석이 보낸 자세, 조종사에게 줄 안내 |

재생 단추에서 화면까지의 순서는 다음과 같다.
1. `platform/web/app.js`가 `/api/simulation/scenario/control`에 POST를 보낸다(`communication/web/domains/uam/scenario_routes.py`).
2. `console_command`가 제어권을 확인하고 `play()`가 벽시계와 하루의 시각을 묶은 뒤(`_anchor`) 상태를 `playing`으로 바꾼다.
3. 하루의 스레드가 0.1초마다(서버의 `tick`이 더 짧으면 그 간격으로) `FlyOnce`를 돈다. `Tick`이 엔진을 벽시계에 맞는 시각까지 0.2초 스텝으로 진행시키고, `Finish`가 `FleetFrame`을 만든다.
4. 하루의 잠금을 놓고, 보는 화면이 있으면 기체의 JSON 글을 쓴다. `Show`가 결과를 `newest_`에 두고 소켓에 1바이트를 보낸다. 이 신호를 `platform/server/web_dashboard/day_bell.py`가 기다린다.
5. `application.py`의 `update_once`가 `newest_view()`로 결과를 가져와 트윈에 반영하고 위험도 계산에 넘긴 뒤 화면별 메시지를 만든다.
6. `/ws/live`(`communication/web/live_routes.py`)가 메시지를 보내고, 브라우저의 `WorkerTrackingClient`가 받아 `globe.replace`로 그린다.

| 묻는 쪽 | 부르는 것 | 하루의 잠금 |
|---|---|---|
| 서버의 화면 갱신 | `newest_view()` | 없음 |
| 상태 조회 | `status_now()`. 명령이 진행 중이라 `None`이면 `status()` | 없음. `status()`는 있음 |
| 패널 경로(`scenario_routes.py`, `operating_context_routes.py`) | `panel_text(name, id, more)` | 있음 |
| 경로 예측(`application.py`의 `trajectory`) | `prediction_input`, `learned_prediction_input`, `prediction_context_matches` | 있음 |
| 조종석(`manual_routes.py`) | `place_manual`, `manual_advice`. 연결과 해제는 `manual_watch`, `manual_unwatch` | 없음. 연결과 해제는 있음 |

`_now`에 자기 시계를 준 세션과 `AERODT_DAY_THREAD=0`인 서버에는 하루의 스레드가 없다. 그때는 부르는 쪽이 `tick()`이나 `advance_view()`로 진행시킨다.

## 2. 스레드와 잠금

| 스레드 | 시작 | 끝 | 만지는 것 |
|---|---|---|---|
| `played-day`, 세션마다 하나 | 서버 시작 때 `start_flying` | 서버 종료 때 `stop_flying`, `close()` | 하루의 잠금을 쥐고 엔진과 시계. 글쓰기와 신호는 잠금을 놓은 뒤 |
| `scenario-recorder`, 기록 장치마다 하나 | 첫 기록 | `DayRecorder::Close` | 열린 파일과 거리 기록. 하루의 잠금은 쥐지 않는다 |
| `next-day-planning` | 매일 반복 계획의 하루 끝 | 다음 날을 올린 뒤 | 계획은 잠금 없이, 교체할 때만 잠금 |
| 서버의 작업 스레드 | 서버 | 서버 | 명령, 패널, 예측. 하루의 잠금을 쥐고 엔진 |

하루의 잠금 `DayLock`은 엔진과 그 부품, 시계, 이력, 예측 표본, 기록 장치의 교체, 세션의 Python 속성을 지킨다. 같은 스레드는 겹쳐 쥘 수 있고 기다린 순서대로 넘어간다. 하루의 스레드는 스텝마다
`Wanted()`를 보고 기다리는 쪽이 있으면 틱을 끊어 양보한다.
**순서는 하루의 잠금, Python의 잠금(GIL), 작은 뮤텍스다.** GIL을 쥔 스레드는 GIL을 놓고 하루의 잠금을 기다린 뒤 GIL을 다시 잡는다. 작은 뮤텍스는 `board_mutex_`,
기록 장치의 `mutex_`, `FleetFrame`의 `writing_`, `PilotMailbox`와 `HeartbeatRows`의 `mutex_`이며, 자기 멤버만 지킨다. 쥔 채로 다른 잠금을 잡거나 다른 객체의 함수를 부르지
않는다. Python 객체를 지울 수 있는 값(`exception_ptr`, 엔진)은 `std::swap`으로 꺼내 뮤텍스를 놓은 뒤 지운다.

서버의 이벤트 루프는 하루의 잠금을 기다리지 않는다. 잠금이 필요한 함수는 경로에서 `asyncio.to_thread`로 부른다. 잠금을 쥔 동안 다음을 기다리는 코드를 새로 넣지 않는다.
- GIL: 다른 Python 스레드가 계산하는 동안 하루가 멈춘다. 엔진 자리에 Python 객체가 있으면(`_python_parts`에 이름이 나온다) 피할 수 없고, 그 사실이 로그에 한 번 남는다.
- 파일: 지금은 기록 파일을 처음 여는 것과, 하루를 끝내거나 바꿀 때 마지막 파일을 쓰는 것만 잠금 안에 있다.
- 네트워크, 다른 스레드의 끝, 다른 스레드가 쥔 채 세션을 부르는 `threading.Lock`.

## 3. 모르고 어기기 쉬운 규칙

| 이름 | 쓰는 자리 | 어기면 |
|---|---|---|
| `DayOwner` | GIL을 쥔 바인딩이 짧게 값을 바꿀 때. 기다리는 동안 GIL을 놓는다 | GIL을 쥔 채 `Lock().lock()`을 부르면 GIL을 찾는 쪽과 서로 기다려 서버가 멈춘다 |
| `WithEngine` | 패널처럼 엔진을 읽어 C++ 값을 만들 때. GIL 없이 잠금을 쥐고 대기와 점유 시간을 남긴다 | 안에서 `py::` 객체를 만들면 GIL 없이 Python을 건드린다 |
| `WithTheDay` | 예측처럼 자주 묻고 `PlayedDay`의 함수를 부를 때. GIL 없이 시작하고 끝낸다 | `DayOwner`로 바꾸면 GIL을 되찾는 동안 하루가 선다 |
| `PlayedDay::Abandon` | `ReleasePython` 안에서만. 잠금 없이 엔진과 기록 장치를 놓는다 | 쓰는 중인 하루의 엔진이 사라진다. 보통은 잠금을 쥐고 `PutOn(nullptr)` |
| `KeepWhileRunning` | 스레드를 가진 객체. 스레드를 만들기 전에 부르고, 스레드가 끝난 뒤 `LetGo` | 도는 중에 객체가 지워지거나 프로세스가 끝나지 않는다 |

예: 새 읽기 함수는 값을 C++로 꺼낸 다음 Python 값으로 바꾼다.
```cpp
// 하루의 잠금, GIL 없음
const auto count = self.WithEngine("event_count", [](ScenarioEngine& engine) { return engine.events->size(); });
return py::int_(count.value_or(0));  // GIL이 있고 하루의 잠금은 없다. 하루가 없으면 count가 비어 있다
```

- `lock()`은 값을 바꾸는 멤버 함수의 바깥에서 쥔다. `PutOn`, `Change`, `Tick` 등은 잠금이 없으면 `MustOwn`이 예외를 낸다. `StopFlying`은 반대로 잠금을 쥔 채 부르면
  예외다. 그래서 `close()`는 `stop_flying()`을 먼저 부르고 잠금을 쥔다.
- 소멸자는 스레드를 끝내지 않고 하루의 잠금도 찾지 않는다. Python 참조를 놓을 때만 GIL을 잡는다(`~NativeDayEngine`).
- 가비지 컬렉터는 하루가 나는 중에 `VisitPython`을 부른다. GIL 아래에서만 바뀌는 멤버를 읽고 다른 잠금은 잡지 않는다. Python 객체를 담는 멤버를 더하면 `VisitPython`과
  `ReleasePython` 양쪽에 넣는다. 빠지면 하루가 메모리에서 지워지지 않는다.
- 내보내기는 `export()`처럼 잠금 안에서 `recorder.take`와 `_take_day`로 값을 뜨고, 잠금 밖에서 `write`와 `read`를 부른다. `write`는 더 늦게 뜬 것이 이미 쓰였으면 아무것도
  쓰지 않는다. 쓰는 쪽은 `_files`를 쥔 채 하루의 잠금을 찾지 않는다.
- 상태가 달라지는 명령은 `_status_version`을 먼저 올리고 끝에서 `status()`를 부른다. 그 사이 `status_now()`는 `None`이다.

## 4. 패널과 프레임

패널은 `SessionFace::Ask`가 잠금을 한 번 쥐고 만든다. `FleetRows::Of`는 물어본 기체의 행만 만들고, 답은 `Json`이며 `AnswerText`가 공백 없는 한 줄로 쓴다. 경로는 그 글을 그대로
보낸다. `FleetRows(engine)`를 Python에서 직접 쓰는 길에는 잠금이 없다. 물리 기체 화면(`platform/server/physical_uam/operations.py`)과 시험이 쓴다.

**패널에 값 더하기**: `day_panels_*.cpp`에서 그 답을 만드는 `Json::Object({...})`에 이름과 값을 넣거나, 뒤에 `answer.AsRecord().Append("이름", 값)`으로 붙인다.
바인딩과 경로는 고치지 않는다. 화면은 `app.js`가 받은 답에서 같은 이름으로 읽는다. 남겨 둔 답은 6절처럼 새로 적는다.

**새 패널**:
1. `day_panels.hpp`에 `Json 이름Panel(FleetRows& fleet, ...)`을 선언하고 `day_panels_*.cpp`에 구현한다.
2. `bindings/day_panels.hpp`의 `Panel`, `PanelOf`(이름), `AnswerOf`(부를 함수)에 넣고, 하루가 없을 때의 답이 `null`이 아니면 `AnswerWithoutADay`에도 넣는다.
3. `scenario_routes.py`에 `return await panel("이름", identifier)` 경로를 더한다. 물리 기체 화면에서도 쓰는 답이면 `ScenarioObservation`의 메서드,
   `physical_uam/operations.py`의 `capture_frame`, `operating_context.py`의 `read`, `operating_context_routes.py`의 경로도 더한다.
4. `app.js`의 API 객체에 주소를 더하고, `tests/web_live/test_day_panels.py`와 `tests/native_parity/cases/day_panels.py`에 넣는다.

**지도에 가는 기체 값 더하기**: `engine/simulation/.../aircraft_now.hpp`의 `AircraftNow`에 두고 `scenario_engine_report.cpp`에서 채운다.
`ToEntity`(`fleet_frame.cpp`)에서 `TwinEntity`로 옮긴다. `TwinEntity`는 `engine/contracts`의 `live.hpp`(구조체와 `Field` 목록)와 `live.py`에
같은 순서로 적으며, `tests/web_live/test_native_contracts.py`가 순서를 확인한다. `states()`의 행에서 프레임을 만드는 `bindings/aircraft_rows.hpp`에도 넣는다.

## 5. 기록 장치

폴더는 작업공간의 `simulation/scenarios/<날짜>/<scenario_id>`다. 첫 기록 전에는 폴더도 스레드도 없다.

| 파일 | 쓰는 때 | 쓰는 곳 |
|---|---|---|
| `recording.json` | 파일을 열 때 | `ScenarioRecorder._open` |
| `tracks.jsonl` | 하루의 시각으로 1초 이상 지난 틱의 끝. 운항편이 있는 기체만 | 기록 스레드 |
| `events.jsonl`, `diagnostics.jsonl` | 틱의 끝, 새로 생긴 것 전부 | 기록 스레드 |
| `proximity.json` | 벽시계 30초마다, `Flush`, 닫을 때. 자리는 `manifest()`의 `proximity.path` | `ProximityRecords` |
| `flights.csv`, `holds.json`, `summary.json`, 분석 파일 | 하루의 끝, 정지, 내보내기 | `ScenarioRecorder.write` |

- `Track`, `Event`, `Diagnostic`은 대기열에 넣고 바로 돌아온다. 디스크가 받지 않은 줄은 다음 쓰기 때 먼저 나가고, 닫을 때까지 못 쓰면 버린다. 실패는 `write_errors`가 센다.
- 파일을 열지 못하면 그 오류가 틱으로 나와 하루가 일시정지한다. 다시 재생하면 여는 것부터 다시 한다.
- 배속, 컴퓨터 속도, 틱을 끊은 횟수와 관계없이 같은 것: 0.2초 스텝마다의 엔진 판단, 기체 상태, 이벤트와 그 시각.
- 달라지는 것: 항적과 거리의 표본 시각, 예측 표본, 수동 조종 자세가 들어가는 스텝, 하루의 끝과 비행 실패를 알아채는 시각. 모두 틱의 끝에서 정해진다.
- 한 틱은 벽시계를 따라잡을 만큼 가고, 상한은 보통 x1에서 0.4초, x10에서 1.2초이며 계산이 밀리면 달라진다. 그래서 항적의 표본 간격은 1초로 일정하지 않다.

## 6. 시험

`python`은 `data/workspace/environment/web_venv/Scripts/python.exe`다. C++를 고친 뒤에는 `python tools/build_calculation.py --all`을 먼저 돌린다. 앞의 버전은
`AERODT_REFERENCE`나 `--reference`로 알려 준다. 같은 폴더의 앞의 버전을 바꿨으면 `--fly-both`를 붙여 남겨 둔 답을 버린다. `real`은 `AERODT_REAL_DAY` 폴더의 실제 계획(107대)을 쓴다.

| 명령 | 확인하는 것 |
|---|---|
| `python tests/native_parity/session_day.py example real` | 화면 메시지, 상태, 경로의 답, 기록 파일 |
| `python tests/native_parity/session_day.py example --only opened flown_by_hand failures` | 몇 초 걸리는 일부. 부분의 이름은 `--list` |
| `python tests/native_parity/session_day.py example --cut-slices` | 틱을 한 스텝씩 끊어도 같은지. 앞의 버전이 필요 없다 |
| `python tests/native_parity/session_day.py example --thread --minutes 1` | 하루의 스레드로 진행시켜도 같은지. 앞의 버전이 필요 없다 |
| `python tests/native_parity/compare.py day_panels day_recorder fleet_frame` | 패널, 기록 줄, 프레임만 비교 |
| `python -m pytest -q tests/native_parity/test_recorded_session_day.py` | 저장소에 남긴 답과 비교. 앞의 버전이 필요 없다 |
| `python -m pytest -q tests/web_live/test_day_lock.py tests/web_live/test_day_thread.py` | 잠금의 차례, 스레드의 시작과 끝, 부하 |
| `python -m pytest -q tests/web_live/test_day_panels.py tests/web_live/test_day_recorder.py` | 패널의 글, 내보내기 순서, 파일 오류, 닫기 |

답을 일부러 바꿨으면 남겨 둔 답을 새로 적는다. `--record`는 `--reference`가 가리키는 폴더의 답을 적으므로 `--reference .`를 붙인다. 패널은
`python tests/native_parity/compare.py day_panels --count 40 --seed 21 --record --reference .`이고, 하루는 `test_recorded_session_day.py` 첫머리의 두 명령에 `--reference . --fly-both`를 붙인다.
부하 시험은 `test_day_thread.py`에 있다. `-k "eight_threads or random_moments"`는 여덟 스레드의 명령과 패널을 바쁜 Python 스레드 옆에서 10초 동안 돌리고, 세션 16개를
임의의 때에 열고 닫는다. 잠금이나 스레드를 고쳤으면 여러 번 되풀이한다. 세션을 연 시험은 반드시 `close()`로 닫는다. 느려진 곳은 `AERODT_HEARTBEAT_TIMING=1`로 서버를 켜고 실행 로그의
`heartbeat_timing`에서 찾는다. `lock.<패널>.wait`는 기다린 시간, `lock.<패널>.hold`는 쥔 시간, `engine.step`의 최댓값은 명령이 스텝 하나를 기다리는 시간이다.
