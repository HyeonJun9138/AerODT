# 전방 두 로터 틸트 1,600 kg 연구 모델

`front_tiltrotor_config.hpp`의 `ApplyFrontTiltrotorConfig(config)`를 명시적으로
적용하는 선택 패키지다. 기본 `aerodt_airtaxi` 10 kg 및 네 로터 틸트 H2 패키지는
그대로 둔다. 이 형식은 C++ 정적 구성 overlay이며 기존 JSONC compiler 입력이 아니다.
manifest와 **컴파일된 실제 구성**은 `validate_front_tiltrotor_package.py`로 대조한다.

기반은 PC73에서 PC81로 가져와 원시 응답 5개를 재현한
`tiltrotor_uam/representative1600_v77` H2다. 질량 1,600 kg, 관성, 로터 최대 추력,
직경·회전수, 날개·조종면을 그대로 상속한다. H2 헤더 SHA-256은 manifest에 고정했다.
전방 정책의 수치 설정은 이 패키지에 있으며 제어기 실행 코드와 분리했다.

| 정적 정의 | 선택 값 |
| --- | --- |
| Airframe | `vtol-front-tiltrotor`, 로터 4개·틸트 2개 |
| Physics | `fast-physics` |
| ControllerKind | `front_tiltrotor` |
| Controller ID | `front-tiltrotor-wrench-v2` |
| 전방 틸트 연결 | `Prop_FL_actuator`, `Prop_FR_actuator`, 실제 mount x > 0 |
| 후방 로터 | `Prop_RL_actuator`, `Prop_RR_actuator`, mount x < 0, 틸트 연결 없음 |
| 축 | body FRD: +x 전방, +y 우측, +z 아래 |
| 실제 틸트 한계 | 0~90°, 최대 5°/s, 기존 구동기 지연 유지 |
| 로터 명령 범위 | 0.02~1.0; 후방 정지 정책 없음 |
| 임무 선회 속도 | 로터 지지 상태 15 m/s; 이 패키지에만 적용 |

앞뒤 구분과 좌우 위치를 ID와 장착 좌표로 함께 검사한다. 배열 순서는 의미가 없다.
각 로터의 실제 회전, 위치 모멘트와 반작용 토크로 힘을 예측하고
`SimpleFlightMixer`의 한 배분 경로가 네 추력과 세 조종면을 제한한다.
앞뒤 동일 collective를 가정하지 않는다. 후방의 0°는 body 기준 수직이며,
기체가 pitch하면 관성계의 수직과 달라진다.

v2는 상승 중 음의 받음각 제약, 자세 참조 속도·가속도 제한, 실제 횡력 기반
뱅크와 공기속도 방향 기반 yaw를 사용한다. 배분의 수직 힘·모멘트 우선순위도
패키지에서 지정하며 불가능한 전방 힘은 잔차로 남긴다. 실제 저장된 여의도↔잠실
항로를 양방향 완주했다. 지형 DEM을 연결하지 않은 명목 동역학 시험이다.

40 m/s·전방 90°까지의 명목 천이/복귀와 수직 착륙을 검증했다. 후방은 순항에서
약 126 N씩의 하한 추력을 사용하므로 **모든 축에 충분한 제어 여유가 있다고
해석하면 안 된다**. 55 m/s는 정적 평형 조사에만 포함했다. 바람·고장·공력 오차,
센서 피드백 폐루프, 다른 적재조건의 강건성은 이 검증 범위에 없다.

저장소 루트에서 다음 명령으로 별도 Physical 연구 모델을 선택한다.

```powershell
.\project_support\tools\start_front_tiltrotor_physical.ps1
# 화면만 먼저 열려면 -Idle, 다른 포트를 사용하려면 -Port 18774
```

선택 DLL은 `project_support/build/front_tilt/bin/Release/aerodt_uam_pilot_front_tiltrotor.dll`이다.
콘솔 설정은 `data/workspace/front_tiltrotor_physical`, 로그는
`data/workspace/logs/runs`에 둔다. 연구 프로세스를 Ctrl+C로 종료하고 기존
Physical 실행기를 사용하면 기존 기본 모델로 돌아간다. 환경 기본값이나 기존 DLL을
교체하지 않으므로 복구용 파일 덮어쓰기가 필요 없다.

빌드·재현 명령, 실패 조건·포화 시간·실제 화면/영상은
최초 구현은 `project_support/docs/validation/20261007_front_tiltrotor.md`,
최신 튜닝과 실제 항로 결과는
`project_support/docs/validation/20261007_front_tiltrotor_tuning.md`를 참고한다.
