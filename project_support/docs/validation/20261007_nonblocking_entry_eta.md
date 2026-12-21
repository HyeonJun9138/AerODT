# 기본 접근 ETA 준비 시간 개선

2026-10-07. 사용자 서버 8766을 제어하거나 재시작하지 않고 별도 실행으로 검증했다.

## 결과

| 항목 | 결과 |
| --- | --- |
| 동일 보존 계획 | 1,141편 / 고유 접근 경로 140개 / 쿼드 88 + 전방 틸트 52 |
| 이전 정밀 초기화 | 486.930초, 정밀 ETA 138개, 미반환 2개 |
| 새 기본 초기화 | 1.186초 (경로·FATO 조합 구성과 DLL 배포 확인 포함) |
| 140개 명목 ETA 계산 합계 | 0.00835초, native 사전 비행 호출 0회 |
| ETA·캐시·기체 연결·계획 생성 시험 | 64 PASS |
| PSU·시설 배정·수동 우선순위·세션 회귀 | 170 PASS |
| 전체 Node | 2,594/2,603 PASS, 기존 동일 실패 9개, 추가 실패 0 |
| 실제 혼합 native 비행 + 목적지 FATO 600초 폐쇄 | 쿼드/KP2A 모두 대기 후 접지·임무 완료, pilot failure 0, problems 0 |

비교 대상은 스케줄 생성 전체가 아니라 그 다음 초기화 단계다. 이전 정밀 실행은
8 worker로 운영 서버와 함께 수행했다. 새 초기화는 정밀 계산을 수행하지 않는다.
빠른 ETA 준비를 140개 실제 비행 검증으로 해석하면 안 된다.

정밀 ETA가 있는 138개와 비교한 초기 오차 중앙값은 쿼드 28.505초(4.14%),
전방 틸트 27.223초(7.43%)였다. 최대 절대 오차는 각각 121.506/121.059초다.
순서 계산용 초기 추정이며 고정 오차 보증이 아니다. 비행 중 실제 위치·속도로 갱신한다.
기존 정밀 미반환 2개(여천·신정2동 → 태화강역)는 약 346.6/351.6초의 명목 ETA가
생겼지만 실제 경로 비행 성공으로 판정하지 않았다.

## 재현 명령

```powershell
project_support/environment/web_venv/Scripts/python.exe project_support/tests/validation/probe_forecast_warmup.py --source-run data/workspace/logs/runs/20261007T080428Z-b3dba244 --native-directory project_support/build/aerodt/windows-release/bin/vehicle_models
project_support/environment/web_venv/Scripts/python.exe project_support/tests/validation/vehicle_binding_fleet_probe.py --restrict
project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_fast_entry_eta.py project_support/tests/web_live/test_entry_forecast_parallel.py project_support/tests/web_live/test_scenario_static_eta.py project_support/tests/web_live/test_scenario_eta_cache.py project_support/tests/web_live/test_vehicle_model_bindings.py project_support/tests/web_live/test_plan_generation.py -q -p no:cacheprovider
node --test project_support/tests/web_live/browser/*.test.mjs
```

정밀 연구 batch가 필요할 때만 첫 명령에 `--precision`을 추가한다. 프로그램에서는
`precise_estimate_to_entry`로 필요한 경로만 요청할 수 있다. 캐시는 로드한 세션
안에서 성공과 실패를 재사용한다. 별도 스레드의 완료 결과를 다시 요청해도 같은
native 작업을 중복 시작하지 않는 시험을 포함한다.

## 증거

- 기본 초기화 원시 ETA/설정/시간: `data/workspace/logs/runs/20261007T083100Z-338f55fb`
- 이전 정밀 초기화와 실패: `data/workspace/logs/runs/20261007T080428Z-b3dba244`
- 실제 혼합·시설 제한 비행 원시 상태/이벤트: `data/workspace/logs/runs/20261007T083114Z-e623216d`
- Python/Node 출력과 기존 실패명 비교: `project_support/forecast_performance_work/eta_*`
- 별도 18827 Web 서버에서 동일 입력의 두 실제 경로를 실행했다. 실제 Cesium 지도와
  조종사 관측·지상 통제 화면, 기존 130 kt 운용 설정, 콘솔 오류·경고 0을 확인했다.
  화면은 검증 대화에 캡처했다. 표시용 강제 위치나 정밀 캐시 주입은 사용하지 않았다.

앞서 같은 조사에서 적용한 native 중복 연산 제거는 `wrench_mixer.cpp`와
`front_tiltrotor_controller.cpp`에 한정된다. 3개 전방 틸트 200초 표본에서 4.33~5.06배
빨랐고 모든 상태·actuator 출력 차이는 0이었다. 쿼드 3개 표본도 출력 차이 0,
Release/CTest 20/20 PASS. 이 보존 성능 변경과 본 ETA 정책 변경은 별도 결과로 취급한다.

## 적용 범위와 복귀

Python 소스 수정이므로 기존 서버 프로세스에는 hot patch하지 않았다. AeroDT 서버를
다음에 정상 재실행한 뒤 생성/불러온 계획부터 적용된다. 브라우저 새로고침만으로
이미 로드한 서버 Python 모듈이 교체되지는 않는다.

물리 모델·제어기·사용자 운용 속도·기존 논문용 패키지는 그대로 사용한다. 정밀 사전
계산이 필요한 연구에서는 명시적 정밀 API/검증 도구를 사용한다. 전체 1,141편 종일
비행과 외란·고장·대규모 동시 교통에 대한 완전 검증은 수행하지 않았다.
