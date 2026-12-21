# 기체 연결 시험의 MAVLink 수신과 파츠별 표시 (2026-11-19)

## 배경

루트 규칙은 PX4·ROS·MAVLink를 현재 빌드 범위에 넣지 않는다고 적고 있었다. 2026-11-19에 사용자가
VehicleTwin의 기체 연결 시험에서 기존 JSON 수신에 더해 MAVLink로도 기체의 데이터를 받아, 빈 배경에
기체의 모습과 움직임을 파츠별로(틸트, rpm, 센서) 보여 달라고 요청했다. 송신 쪽 모사기는 나중에 따로 만든다.

## 결정

1. **MAVLink는 기체 연결 시험의 수신 전용으로만 범위에 넣는다.** 격리된 시험 수신기 안에서만 쓰고,
   World·비행 제어·운용 경로에는 넣지 않는다. PX4 연동, ROS, MAVLink 송신(명령, 하트비트)은 여전히 범위 밖이다.
   루트 `AGENTS.md` 1절에 이 예외를 적는다.
2. **외부 라이브러리를 들이지 않는다.** `communication/mavlink_wire.py`가 v1/v2 프레임과 common 방언의
   메시지 14종만 읽는다. 각 메시지의 CRC_EXTRA는 그 메시지의 필드 목록에서 계산하고, 시험이 공개 상수와 대조한다.
   목록 밖의 메시지는 세기만 한다.
3. **전송은 UDP 수신이다**(`communication/mavlink_udp.py`, 기본 포트 14550). 서명은 검증하지 않고 건너뛴다.
   인증과 암호화가 없으므로 JSON 수신과 같이 믿을 수 있는 내부망 전용이다.
4. **계약을 넓힌다.** `digital_twin/contracts/test_attitude.py`에 `VehicleObservation`(메시지 하나가 전하는
   이름 붙은 원시 값)을 더하고 `TestAttitude.vehicle`로 싣는다. `POST /api/twinning-test/start`는 `transport`
   (`jsonl_tcp` 기본, `mavlink_udp`)를 받고, `GET /api/twinning-test`는 `transport`와 `vehicle`
   (로터·틸트·조종면·대기 자료·전원·기체 상태·메시지별 수신 상태)을 더해 답한다. 기존 필드는 그대로다.
5. **출력 채널을 파츠로 읽는 약속은 시험의 것이다.** MAVLink에는 틸트·조종면 각도의 표준 메시지가 없어
   `SERVO_OUTPUT_RAW`의 출력 1–10을 로터·틸트·조종면으로 읽는 표를 `digital_twin/runtime/twinning_test.py`에 둔다
   (`project_support/docs/twinning_test_mavlink_v1.md`). 기체의 구동기 모델(model package)이 아니며 제어에 쓰이지 않는다.
   회전수는 출력에서 추정하지 않고 `ESC_STATUS`가 올 때만 쓴다. 3초 넘게 오지 않은 값은 현재 값으로 내지 않는다.
6. **화면의 기본은 빈 배경의 기체다**(`digital_twin/visualization/web/twinning_aircraft_view.js`). 밝은 테마는 흰색,
   어두운 테마는 검정에 가까운 바탕이다. 비행 리그(KP-2A)의 로터·틸트·조종면을 파츠별로 움직이고, 각 파츠 옆에
   수신값을 두고 선으로 잇는다. 빈 배경에서는 기수 방향을 화면에 고정하고 롤·피치만 반영한다(요는 수치와 지도 보기).
   기존 지도 보기는 그대로 두고 화면에서 고른다. 기본 모델은 KP-2A다.

## 고친 것 (2026-11-19, 같은 날 사용자 요청)

- 화면 이름은 `동기화 설정`이다(명세의 id는 `link_test` 그대로). 기체를 연결하고, 받은 값대로 움직이는지
  파츠별로 확인하는 화면으로 한정한다. 6항의 지도 보기는 이 화면에서 뺐다.
- 지도는 새 화면 `실시간 모니터링`(`vehicle_monitor`,
  `user_application/web/domains/uam/live_twinning/vehicle_monitor_studio.js`)이 맡는다. 같은 수신기의
  `GET /api/twinning-test`만 읽고 아무것도 보내지 않는다. 지형, 대기, V-World 건물이 있는 지도
  (`digital_twin/visualization/web/twinning_monitor_map.js`) 위에 비행 리그를 그리고, 받은 값을 화면
  네 가장자리의 계기(방위 테이프, 속도·고도 테이프, 자세계, 로터 회전수, 틸트, 조종면, 전원, 수신 항목)로 보여 준다.
  계기의 움직임은 받은 값 사이의 전환뿐이며, 받지 않은 값은 "—"로 둔다.
- 두 화면이 한 수신기를 보므로 `동기화 설정`을 떠나도 수신을 멈추지 않는다. 멈추는 것은 그 화면의 `중지`와
  브라우저 페이지가 사라질 때(pagehide)다. 계약과 API는 바뀌지 않았다.
- 로터·틸트·조종면을 움직이는 코드는 `twinning_rig_pose.js` 하나이고 두 화면이 같이 쓴다.
- 지도의 높이 기준은 첫 위치의 지형 높이다(`sampleTerrainMostDetailed`로 한 번 묻는다). 기존 평면 지도
  (`twinning_map.js`)는 `ground()`가 0을 답해 전과 같다.

## 하지 않은 것

- 파츠 위치를 잰 모델은 KP-2A뿐이다. 다른 모델은 기체 전체에 대한 값만 표시한다.
- 모니터링 지도의 추적 시점은 건물을 피하지 않는다. 기체가 건물 사이를 지나면 시점이 건물 안에 들어갈 수 있다.
- 실제 PX4나 실기체로 확인하지 않았다. 시험용 송신 스크립트로 확인했다.
- 출력 채널 배치를 화면에서 바꾸는 기능.
