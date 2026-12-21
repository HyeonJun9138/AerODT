# OperationalTwin의 운용 시스템 연결 (2026-11-19)

## 배경

OperationalTwin의 첫 화면은 외부 운용 시스템과의 연결이다. 지금 붙일 수 있는 외부 시스템은 없고,
나중의 감시 정보(UAM의 ADS-B에 해당하는 것)를 모사하는 송신 서버를 따로 운영할 계획이다. 그래서
이번에는 운용자가 그 서버의 IP와 포트를 넣어 연결할 수 있게 한다.

Twin이 외부 관측을 받는 경로는 이미 있다(`PhysicalInput`, `GET /api/live/uam`). Twin이 송신 서버의
`/api/v1/status`·`/api/v1/telemetry`·`/api/v1/operations`를 조회하고, 식별·정렬·상태 추정을 거쳐
World의 entity로 올린다. 다만 그 송신 주소는 SSH 터널을 전제로 `http://127.0.0.1:<포트>`만 받았다.

## 결정

1. **새 수신 경로를 만들지 않는다.** OperationalTwin의 연결은 기존 Physical UAM 입력의 송신 주소를
   바꾸는 일이다. 화면은 `GET /api/live/uam`을 1초마다 읽기만 하고 현재 상태를 따로 갖지 않는다.
2. **`PUT /api/live/uam/source`가 받는 주소를 넓힌다.** `http://<IPv4>:<포트>`이고, 주소는 이 PC
   (127/8)이거나 내부망(10/8, 172.16/12, 192.168/16) 또는 VPN(100.64/10), 포트는 1024~65535다.
   이름, 다른 스킴, 경로가 붙은 주소, 공인 주소, 링크 로컬(클라우드 메타데이터) 주소는 거부한다.
3. **`DELETE /api/live/uam/source`를 더한다.** 송신 주소를 지워 수신을 끝낸다. 지운 상태는 재시작 뒤에도 유지된다.
4. **주소를 바꿀 수 있는 사람은 그대로다.** 두 요청 모두 Twin PC 자신(loopback)에서 온 same-origin
   요청만 받는다. 다른 PC의 브라우저로 대시보드를 열어서는 바꿀 수 없다.
5. Twin이 그 주소에 보내는 요청은 정해진 세 경로의 GET뿐이고, 리다이렉트를 따르지 않으며 환경의
   프록시 설정을 쓰지 않는다(기존과 같다).
6. **송신 측 자료를 화면에서 내려받게 한다.** `user_application/web/domains/uam/operational_twin/sender_kit/`에
   송신 규격(`p2d_sender_api_v1.md`), 예시 패킷, 표준 라이브러리만 쓰는 참조 송신기(`reference_sender.py`)를 둔다.
   예시 패킷과 참조 송신기는 Twin의 수신 코드(`validate_packet`, `UamSensorRecords`, `estimate`)로 시험한다.

## 넓히는 까닭과 한계

운용자가 화면에서 주소를 넣을 수 있어야 한다는 것이 요구다. 서버가 사용자가 준 주소로 요청을 보내게
되므로 범위를 좁게 잡았다. 주소는 숫자 IPv4만, 범위는 내부망과 VPN만, 입력은 Twin PC의 화면에서만이다.
전송은 여전히 평문 HTTP이고 인증이 없다. 믿을 수 있는 망 밖의 송신 서버를 붙이려면 인증과 암호화를
먼저 정해야 하며 이 결정의 범위 밖이다.

같은 작업 폴더를 쓰는 서버들은 송신 주소 설정 파일(`data/workspace/settings/physical_uam.json`)을
공유한다. 한 서버에서 바꾼 주소는 다른 서버가 다시 시작할 때 읽힌다.

## 하지 않은 것

- 외부 감시 정보(실제 ADS-B 등)의 수신기. 지금은 `provenance: "physical_emulation"`인 패킷만 받는다.
- 여러 송신 서버의 동시 연결. 송신 주소는 하나다.
- FPE, 역할 에이전트, 평가, 실행. OperationalTwin의 화면에는 연결과 Twinning Module만 있다.

## 검증

`project_support/tests/web_live/test_physical_source_address.py`, `test_p2d_sender_kit.py`,
`project_support/tests/web_live/browser/operational_twin.test.mjs`. 실제 화면은 참조 송신기를 붙여 확인한다.
