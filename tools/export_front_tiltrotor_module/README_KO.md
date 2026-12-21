# KP2A 전방 틸트 1,600 kg — 외부 사용 묶음

이 폴더 전체를 복사하면 AeroDT 서버 없이 기체 동역학과 자동·수동 제어기를 실행할 수 있습니다.
현재 AeroDT의 **front_tiltrotor_uam/0.2.0**, **front-tiltrotor-wrench-v3**와
KP2A 외형을 함께 보존했습니다. 보정된 1,600 kg H2 기본 모델과 전방 틸트 오버레이를 모두 포함합니다.

**확인된 미통과: 현재 수동 제어기의 역천이에서 약 32.5 m 고도 손실 후 회복하는 구간이 있습니다.**
5 m 기준 미통과로 기록했으며, 전체 천이 성능이 검증된 모델이라는 의미로 전달하지 않습니다.
자동 7 km 예제는 착륙까지 완료했습니다. 세부값·실패 원시 로그는 `validation/result.json`과
`docs/flight_characteristics.md`에 있습니다.

## 빠른 시작

Windows x64와 Python 3.10 이상에서 다음 명령을 이 폴더 안에서 실행합니다.
Python 추가 패키지나 AeroDT 설치는 필요하지 않습니다.

```powershell
python tools/verify_bundle.py
python examples/fly_route.py
python examples/manual_flight.py
python tools/serve_viewer.py --open
```

뷰어 주소는 `http://127.0.0.1:8891/viewer/`입니다. 인터넷 없이 KP2A 외형을 회전·확대하고,
실제 예제 로그의 호버·중간 틸트·순항 상태를 볼 수 있습니다. 뷰어 종료는 터미널에서 Ctrl+C입니다.
GLB 자체는 `visual/kp2a/`에 있으며 다른 glTF 2.0 지원 도구에서도 가져올 수 있습니다.
뷰어는 기록된 구동기 상태를 보여주는 외형 관찰 화면입니다. 지구 지도나 운항 서버는 포함하지 않습니다.

운용 속도는 호출자가 지정합니다.

```powershell
python examples/fly_route.py --speed-mps 66.87772
python examples/manual_flight.py --speed-mps 66.87772
```

40 m/s는 기본 예제 조건이며 명령 상한이 아닙니다. 원래 모델의 actuator 범위와 물리 수치 보호값은
소스 그대로 보존했습니다. 높은 속도를 입력할 수 있다는 사실이 모든 경로에서의 추종 성공을 뜻하지 않습니다.

## 들어 있는 것

| 위치 | 용도 |
| --- | --- |
| `module.json` | 외부 도구용 모델·외형·라이브러리·검증 결과의 진입 경로 |
| `specifications/effective_model.json` | 실제 컴파일된 설정에서 추출한 질량·관성·장착 위치·추력·공력·틸트 및 천이 파라미터 |
| `source/` | 물리, actuator, SimpleFlight 제어·배분, runtime, 경로 유도, 모델 패키지와 기존 native 시험 |
| `bin/` | Windows x64 자동 비행 DLL, 수동 비행 DLL, CLI, 제원 추출기 |
| `python/kp2a/` | 독립 Python 연결 모듈. 계산은 동일 C++ DLL에 위임 |
| `include/kp2a_c_api.h` | 외부 C/C++·C#·MATLAB 등의 연결에 사용할 기존 C ABI 선언 |
| `examples/` | 자동 임무·수동/AP·천이·복귀·착륙 실행 예제 |
| `docs/` | 제원/비행 특성, 좌표·단위·API, 외형 연결 및 빌드 설명 |
| `visual/kp2a/` | 현재 KP2A 비행용 GLB, 원거리 GLB, 출처, 원본 메타데이터, 이 묶음용 manifest |
| `viewer/` | 오프라인 Cesium 외형 뷰어와 실제 actuator 관측 연결 코드 |
| `validation/`, `data/workspace/logs/runs/` | 이번 독립 실행 결과·그래프·외형 화면·원시 로그 |
| `provenance.json`, `checksums.sha256` | 원본 소스별 SHA-256 및 전달 파일 전체 무결성 |

새 기체를 추가할 때는 기체별 모델 패키지와 제어기 선택을 분리합니다.
현재 연구 모델에 다른 외형만 연결한다고 그 실기체의 제원이나 동역학이 재현되지는 않습니다.
KP2A 외형과 이 1,600 kg 연구용 동역학을 실제 제작사 검증 모델로 해석하지 않습니다.

## 외부 프로그램 연결

```python
import sys
sys.path.insert(0, r"이_폴더의_경로/python")
from kp2a import create_pilot, pilot_state

points = [(0, 0, -30, 2, 0, 2), (200, 0, -30, 8, 0, 8),
          (200, 0, 0, 2, 0, 2)]
flight = create_pilot(points)
try:
    for _ in range(1800):
        state = pilot_state(flight.advance(0.1))
        actuators = flight.actuator_observation()
        # 외부 엔진에는 관측을 전달합니다. rear tilt는 항상 0입니다.
        if state["complete"]:
            break
finally:
    flight.close()
```

전체 C++ 설정은 `source/kp2a_config.hpp`의 `MakeKp2aResearchConfig()`로 얻습니다.
`effective_model.json`은 조회용입니다. 값을 바꾸어 동역학에 적용하려면
해당 model package를 변경하고 DLL을 재빌드합니다. 상세 절차는 `docs/integration.md`를 참조하세요.

## 검증과 범위

`validation/result.json`은 이번 독립 패키지 실행 결과이고 `validation/ctest.txt`는 native 회귀 결과입니다.
새 폴더에서 다시 검증하려면 `python tools/validate.py --include-operator-speed`를 실행합니다.
이 명령은 새 원시 로그를 보존하고 `validation/result.json`과 뷰어용 `validation/replay.json`을 갱신합니다.
성능 기준 미통과가 있으면 종료코드 2를 반환합니다. 단독 수동 예제도 같은 방식으로 미통과를 알립니다.
기준을 낮추지 않았으며, 바이너리/자산의 이동성 확인과 비행성능 판정을 구분합니다.
그래프는 `python tools/plot_logs.py <events.jsonl> <output.svg>`로 다시 생성합니다.

포함된 Windows 바이너리는 x64용입니다. Linux/macOS는 C++20 소스로 재빌드하는 경로를 제공하며,
해당 OS의 실행 검증을 Windows 검증으로 대신하지 않습니다. 다중 기체 스케줄러, 시설 점유,
Live Twin 상태 추정, AI 학습과 논문 자료는 이 단일 기체 모듈의 구성 요소가 아닙니다.

소스·Cesium·KP2A 외형의 권리는 각각 `licenses/`, `viewer/vendor/cesium/`,
`visual/kp2a/attribution.txt`를 따릅니다. 소스의 MIT 라이선스를 KP2A 외형에 적용하지 않습니다.
