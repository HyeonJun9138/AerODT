# Dynamic KAFC SITL Core

KAFC 비행제어기와 Dynamic 6-DOF 동역학 플랜트를 연결한 최소 headless SITL입니다.
headless 코어와 별도로, 기체 DB 준비·Mission 업로드·결과 열람을 위한 로컬 브라우저
UI를 제공합니다. 외부 UMAP UI도 WebSocket으로 연결할 수 있습니다.

## 구성

- `kafc/kafc/`: MC, FW, VTOL 제어기와 Mission 실행기
- `dynamic/physic/`: 6-DOF, 공력, 환경, 착륙장치, 추진 계통
- `dynamic/sitl/`: Mission 런타임과 UMAP WebSocket 연결부
- `db/`: 기체 형상, 공력, 추진, 제어 파라미터
- `missions/sample_vtol.json`: UI 업로드 형식의 예제 Mission
- `missions/sample_vtol.plan`: QGroundControl 형식의 예제 Mission
- `mission_ui/`: DB 교체, Plan 변환, 실행별 로그/Plot을 제공하는 로컬 UI 어댑터
- `run_sitl.py`: 단순 호버 및 UI Mission SITL 진입점

## 설치

Python 3.10 이상이 필요합니다.

Windows에서는 **`Install_Packages.bat`을 먼저 더블클릭**하면 됩니다. Python을
찾아 프로젝트 폴더 안에 `.venv`를 만들고, Dynamic/KAFC와 UI Plot에 필요한 패키지를
설치한 뒤 import를 검사합니다. 처음 설치할 때는 인터넷 연결이 필요합니다.
설치가 끝나면 **`Mission_UI.bat`을 더블클릭**하세요. 이 런처는 `.venv`의 Python을
우선 사용하므로 별도로 가상환경을 활성화할 필요가 없습니다. 설치 실패 시 콘솔에
원인을 표시하며, 해결 후 같은 설치 파일을 다시 실행할 수 있습니다.

다른 PC로 압축해 옮길 때는 `.venv`, `__pycache__`, `.pytest_cache`, `*.egg-info`
폴더를 제외하고, 새 PC에서 Python 설치 후 `Install_Packages.bat`을 다시 실행하세요.
기체 `db/`와 소스 폴더 구조는 유지해야 합니다. 기존 결과가 필요하면 `logs/`도
포함하세요. 설치 배치파일은 Python 자체를 설치하지 않습니다.

명령행에서 수동으로 설치하는 경우:

```bash
python -m pip install -e . -e ./kafc
```

로컬 UI의 PNG Plot 기능에는 별도 선택 의존성이 필요합니다. headless 코어에는
Matplotlib 의존성이 추가되지 않습니다.

```bash
python -m pip install -e ".[ui]"
```

## 기본 SITL

기본 실행은 `kp2b_v23`을 10 m에서 5초 동안 호버시킵니다.

```bash
python run_sitl.py
python run_sitl.py --duration 20 --altitude 15 --realtime
```

## UMAP Mission UI 연결

Windows에서는 루트의 `Mission_UI.bat`을 더블클릭하면 Mission UI 서버와 기본
브라우저가 열립니다. 기체 DB를 적용할 때 SITL이 시작됩니다. 프로그램을 닫을 때는
같이 열린 콘솔에서 Ctrl+C를 누릅니다.

```text
Mission_UI.bat
```

브라우저 UI에서는 다음 세 단계로 작업합니다.

1. **기체 / DB 준비**: `kp2a_v05` 또는 `kp2b_v23`을 선택합니다. 필요한 경우
   교체 대상 CSV를 고르고 기본 파일을 다운로드해 편집한 뒤 사용자 CSV를 올립니다.
   여러 파일을 교체 목록에 추가하고 **DB 적용 · 시뮬레이터 준비**를 누릅니다.
   예를 들어 kp2b에서 `aero/aero_clean.csv`만 교체하면 나머지 DB는 kp2b 기본값을
   사용합니다. 공력, 중량, 형상, 추진, 제어 파라미터 등 기체 폴더 내 기존 CSV를
   개별 교체할 수 있습니다. CSV 열과 단위는 기존 형식을 따라야 합니다.
2. **Mission 실행**: **.plan / JSON 열기**로 사용자 Mission을 불러옵니다.
   변환 안내, waypoint 표와 경로를 확인한 뒤 **Mission 업로드 → START**를 누릅니다.
   FLIGHT COMMANDS의 **시뮬레이션 배속**에서 1·2·4배를 선택하고 **배속 적용**을
   누를 수 있습니다. 실행 중 변경해도 Mission을 재시작하지 않습니다. DB 적용 전
   선택한 배속도 적용됩니다. Sim time 아래에 요청 배속과 실제 달성 배속이 표시됩니다.
   JSON 저장으로 변환된 KAFC Mission을 보관할 수 있습니다. 기존 표 편집,
   Arm/Hold/RTL/Land/Pause/Resume/Restart 기능도 사용할 수 있습니다.
3. **결과 / 로그**: **시뮬레이션 종료 · 결과 저장**을 누르거나 Mission이 완료되면
   실행별 CSV와 주요값 PNG가 저장됩니다. 결과 목록에서 이전 실행을 다시 열고,
   전체 주요값 또는 원하는 숫자 채널(최대 4개)을 Plot하고 PNG/CSV를 다운로드할
   수 있습니다. CSV의 처음 100행은 UI 안에서도 미리 볼 수 있습니다.

DB는 임시 실행용 복사본에 적용하므로 `db/` 원본을 덮어쓰지 않습니다. 교체 CSV의
열/숫자/공력 격자 검사와 실제 DB 로딩·동역학 1스텝 검증을 통과해야 적용됩니다.
검증 실패 시 현재 실행은 유지됩니다. 기체/DB 재적용은 DISARM 상태에서만 가능하며,
적용하면 시뮬레이션과 업로드된 Mission이 초기화됩니다. 교체 목록은 현재 실행을
위한 설정이며 프로그램을 종료한 뒤에도 재사용하려면 사용자 CSV를 보관해 두세요.

### QGroundControl .plan 지원 범위

Plan 버전 1 / mission 버전 2의 SimpleItem을 지원합니다.

| MAVLink 항목 | KAFC 변환 |
| --- | --- |
| NAV_VTOL_TAKEOFF (84) | VTOL_TAKEOFF |
| NAV_WAYPOINT (16), hold=0 | FW_WAYPOINT |
| DO_VTOL_TRANSITION (3000), state 4/3 | VTOL_TRANSITION_FW / MC |
| NAV_VTOL_LAND (85) | VTOL_LAND |
| NAV_TAKEOFF / LAND (22/21) | 경고와 함께 수직 VTOL 이륙/착륙으로 변환 |
| DO_CHANGE_SPEED (178) | 절대 대기속도(type=0, speed>0, throttle=-1) 변경 |

Home 위치에 초기 HOLD를 추가합니다. 첫 순항점 전에 FW 전환이 없으면 추가하고,
고정익 상태에서 착륙하면 직전 경로점에 MC 전환을 추가합니다. 추가된 항목은 UI의
변환 안내와 표에 표시됩니다. KAFC의 전환/경로 추종을 사용하므로 원본 autopilot의
yaw, 수락/통과 반경, 착륙 접근 방식까지 동일하게 재현하지는 않습니다.

Home 상대고도(frame 3/6)는 Home AMSL 고도를 더하고, 절대고도(frame 0/5)는 그대로
사용합니다. UI의 waypoint 고도는 AMSL입니다. 지형은 Home 고도의 평면으로
가정하므로 이륙점은 Home과 같고 착륙 고도는 Home 고도와 같아야 합니다.

ComplexItem(Survey/복합 착륙 패턴), 지형 추종 고도, MC 이동 waypoint, DO_JUMP,
대기/선회 등의 미지원 명령은 변환 오류로 표시합니다. GeoFence/Rally points는
경고를 표시하고 적용하지 않습니다. 지원하지 않는 명령을 조용히 생략하지 않습니다.

변환 규격: [QGroundControl Plan 형식](https://docs.qgroundcontrol.com/Stable_V4.4/en/qgc-dev-guide/file_formats/plan.html),
[MAVLink 명령/좌표계](https://mavlink.io/en/messages/common.html).

### 저장되는 결과

로그는 ARM 또는 Mission 시작부터 **시뮬레이션 시간 기준 20 Hz**로 기록합니다.
배속과 WebSocket 화면 수신 주기는 CSV 표본 간격에 영향을 주지 않습니다.
동역학 적분 주기 전체를 기록하는 로그는 아닙니다. 일시정지 시 같은 시뮬레이션 시각의
중복 행은 저장하지 않습니다. Mission 완료, 수동 종료, 재시작/초기화 시 해당 기록을
마감합니다. 로그 연결 오류는 UI에 표시합니다.

```text
logs/sitl/<UTC시각_실행ID>/
  flight.csv       # 전체 기록 (Excel 호환 UTF-8 BOM)
  metadata.json    # 기체, 교체 파일, Mission, 기록 주기/기준, 배속 변경 이력, 종료 상태
  overview.png     # 고도, 대기/지상속도, 자세, 모터 명령
  plot_*.png       # UI에서 선택한 채널 Plot
```

CSV에는 시뮬레이션 시간, AMSL 고도, NED 위치/속도, body 속도, 자세/각속도,
대기/지상속도, 받음각/옆미끄럼각, throttle/tilt/조종면 명령, 비행 모드와 waypoint가
포함됩니다. 열 이름에 단위를 명시합니다. Plot은 긴 기록을 최대 약 10,000개 점으로
줄여 그리며 CSV에는 받은 모든 샘플을 보존합니다. 결과는 다음 실행에서도 목록에 남습니다.

`mission_ui/`는 런처가 사용하는 선택 어댑터입니다. headless 제어기/동역학 모델은
UI, Plan 변환기, Matplotlib을 import하지 않습니다.

### 시뮬레이션 배속

배속은 실제 시간에 대한 계산 진행률입니다. 목표 비행속도(m/s), 제어기/동역학의
계산 간격(기본 0.01초), Mission의 시뮬레이션 시간 조건을 바꾸지 않습니다.
목표 배속을 달성하지 못해도 계산 스텝을 생략하지 않습니다. UI의 실제 배속은
최근 약 1초 구간의 시뮬레이션 진행률로 측정하므로 변경 직후에는 측정 시간이
필요합니다. 일시정지 중 배속 변경은 재개 후 적용됩니다.

DB 준비 후 처음 ARM/START하기 전에는 동역학 시간도 대기합니다. 사용자가
업로드 후 START까지 기다린 실제 시간 때문에 초기 상태가 달라지는 것을 막습니다.
일단 ARM한 뒤에는 DISARM해도 시뮬레이션은 진행하며 모터 정지에 따른 운동을 계산합니다.

동일한 DB·Mission·초기조건과 같은 시뮬레이션 시각의 명령이라면 배속별 물리 결과를
비교할 수 있습니다. 서로 다른 시뮬레이션 시각에 HOLD/LAND/경로 변경을 입력한 실행은
입력 조건이 달라지므로 같은 결과를 보장하지 않습니다. 이전에 저장한 화면 수신 기준
로그는 결과 화면에 `이전 기록`으로 구분합니다.

브라우저 없이 Mission 서버를 실행하는 경우에도 배속을 지정할 수 있습니다.

```bash
python run_sitl.py --ui --speed 4
```

외부 WebSocket 클라이언트의 실행 중 변경 명령:

```json
{"command": "set_simulation_speed", "payload": {"speed": 2}}
```

MC 복귀 중 비정상 지면 접촉이 재현된 긴 Mission의 문제는 배속 기능 추가와 별개로
남아 있습니다. 배속별 결과 일치가 정상적인 Mission 완주를 뜻하지는 않습니다.

콘솔에서 직접 실행하려면 다음 명령을 사용합니다.

```bash
python launch_mission_ui.py
```

다음 명령은 실시간 SITL과 UMAP 호환 WebSocket 서버를 실행합니다.

```bash
python run_sitl.py --ui
```

UMAP의 연결 주소는 기본적으로 `ws://127.0.0.1:8765`입니다. 다른 주소가
필요하면 `--ws-host`와 `--ws-port`를 사용합니다. `--ui` 모드는 Ctrl+C를
누를 때까지 실행됩니다.

UI의 일반적인 명령 순서는 다음과 같습니다.

1. `upload_mission`: UI에서 작성한 Mission JSON 업로드
2. `arm`: 기체 Arm(선택 사항이며 Start가 자동 Arm함)
3. `start_mission`: AUTO Mission 시작
4. 필요 시 `hold`, `rtl`, `land`, `pause`, `resume`, `restart`

비행 중 `update_mission`도 지원합니다. 안전을 위해 기체가 Arm 상태이고,
AUTO Mission 비행 중이며, 현재 VTOL 모드가 `VTOL_FW`일 때만 갱신됩니다.
마지막 두 waypoint는 각각 `VTOL_TRANSITION_MC`, `VTOL_LAND`로 정규화됩니다.

명령 형식은 다음과 같습니다.

```json
{
  "command": "upload_mission",
  "payload": {
    "mission_name": "My mission",
    "waypoints": []
  }
}
```

Mission 예시는 `missions/sample_vtol.json`을 참고하십시오. 서버는 같은
WebSocket 연결로 자세, 위치, 속도, 제어 모드, 활성 waypoint 및 Mission
상태를 지속해서 전송합니다.

## 검증

```bash
python run_sitl.py --duration 2
python -m pytest test -q
```

KAFC와 Dynamic 동역학은 서로 직접 소유하지 않습니다. `dynamic/sitl/`의 런타임이
KAFC actuator 출력을 플랜트 입력으로 전달하고, 플랜트 blackboard를 다음 제어
주기의 입력으로 제공합니다.
