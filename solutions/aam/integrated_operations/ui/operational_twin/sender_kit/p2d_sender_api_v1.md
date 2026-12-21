# AeroDT P2D 송신 규격 v1

운용 시스템(Physical)이 AeroDT Digital Twin에 기체 관측을 넘기는 방법입니다.
같은 폴더의 `reference_sender.py`가 이 규격대로 동작하는 예제 서버이고,
`sensor_packet_example_v1.json`이 그 서버가 보내는 패킷 한 개입니다.

## 1. 연결 방식

- **Twin이 묻고, 송신 서버가 답합니다.** 송신 서버는 HTTP 서버이며 Twin을 호출하지 않습니다.
- Twin은 OperationalTwin의 연결 화면에 입력한 `http://<IPv4>:<포트>`로 약 0.1초마다 조회합니다.
- 주소는 Twin PC 자신이거나 내부망·VPN 주소(10/8, 172.16/12, 192.168/16, 100.64/10)여야 하고 포트는 1024~65535입니다.
- 암호화와 인증이 없습니다. 믿을 수 있는 망에서만 쓰고 공인 IP에 직접 열지 않습니다.
- 응답은 UTF-8 JSON, 리다이렉트 없이 `200`이어야 합니다. 한 응답은 8 MB 이하입니다.

| 요청 | 용도 | 필수 |
|---|---|---|
| `GET /api/v1/status` | 실행 식별자와 서버 시각(시계 정렬) | 필수 |
| `GET /api/v1/telemetry` | 기체별 최신 관측 패킷 | 필수 |
| `GET /api/v1/operations` | 운항 보고와 계획 | 선택 |

## 2. `GET /api/v1/status`

```json
{"schema_version": 1, "process_id": "refsender-1795000000", "server_time": 1795000120.5, "telemetry_shards": 1}
```

| 필드 | 형식 |
|---|---|
| `process_id` | 이번 실행의 식별자. 영문·숫자·`_`·`-` 1~100자. 서버를 다시 시작하면 바뀌어야 합니다 |
| `server_time` | 응답을 만든 시각, Unix 초(소수). Twin 시계와 300초 넘게 다르면 거부합니다 |
| `telemetry_shards` | `1`. (`4`는 기체가 많을 때의 병렬 조회이며 이 문서 범위 밖입니다) |

Twin은 이 응답 세 번의 왕복 시간으로 두 시계의 차이를 구해, 패킷의 모든 시각을 Twin 시각으로 옮깁니다.

## 3. `GET /api/v1/telemetry`

질의: `after`(Twin이 마지막으로 받은 `sequence`), `process`(Twin이 알고 있는 `process_id`), `delivery=latest`.
`process`가 지금 실행과 다르면 `after`를 0으로 봅니다.

```json
{"schema_version": 1, "process_id": "refsender-1795000000", "server_time": 1795000120.5,
 "packets": [ ...기체마다 최신 패킷 한 개... ],
 "latest_sequence": 1206, "oldest_sequence": 1201, "coalesced_packets": 0,
 "delivery": "latest", "shard": 0, "shards": 1, "has_more": false}
```

- `packets`는 256개 이하이며 `sequence`가 `after`보다 큰 것만 담습니다. 새 관측이 없으면 빈 배열입니다.
- `latest_sequence`는 지금까지 만든 가장 큰 `sequence`입니다. Twin은 다음 조회의 `after`로 씁니다.
- `coalesced_packets`는 최신 것만 보내느라 건너뛴 패킷 수(0~2048)입니다.

## 4. 센서 패킷

| 필드 | 형식 |
|---|---|
| `schema_version` | `1` |
| `message_type` | `"aerodt.uam.sensor_packet"` |
| `provenance` | `"physical_emulation"` |
| `process_id` | `status`와 같은 값 |
| `aircraft_id` | 기체 식별자. 영문·숫자·`_`·`-` 1~100자 |
| `mission_id` | 한 번의 비행 식별자. 바뀌면 Twin은 새 비행으로 봅니다 |
| `sequence` | 이번 실행에서 패킷마다 1씩 커지는 정수(기체 구분 없이 하나의 번호) |
| `source_started_at` | 송신 서버가 시작한 시각 |
| `mission_started_at` | 이 비행이 시작한 시각 |
| `sent_time` | 이 패킷을 만든 시각 |
| `sensors` | 아래 센서들의 최신 관측. 키는 `gnss` `ahrs` `barometer` `imu` `vehicle` 중에서 |
| `samples` | 패킷 사이의 추가 관측(100개 이하). 없으면 `[]` |
| `intent` | 지금 향하는 경로. 아래 참조 |
| `route` | `{"origin": "출발지", "destination": "도착지"}` (표시용) |

시각은 모두 송신 서버 시계의 Unix 초이며 `source_started_at ≤ mission_started_at ≤ sent_time`이어야 합니다.
`sent_time`이 30초 넘게 지난 패킷은 버립니다. 같거나 작은 `sequence`는 중복으로 셉니다.

### 센서 한 개

```json
{"sensor_id": "gnss", "sample_time": 1795000120.5, "sequence": 1201, "nominal_hz": 10,
 "frame": "WGS84_ellipsoid/NED", "values": {...}, "uncertainty": {...}}
```

`sample_time`은 그 값을 실제로 잰 시각입니다(`mission_started_at` 이상, `sent_time` 이하).
새로 재지 않았으면 이전 값을 새 시각으로 다시 보내지 않습니다.

| 센서 | `frame` | `values` | `uncertainty` |
|---|---|---|---|
| `gnss` | `WGS84_ellipsoid/NED` | `latitude_deg` `longitude_deg` `altitude_ellipsoid_m` `velocity_ned_mps[3]` | `position_variance_ned_m2[3]` `velocity_variance_m2ps2[3]` |
| `ahrs` | `body_FRD_to_NED` | `heading_deg` `pitch_deg` `roll_deg` | `attitude_variance_deg2[3]` |
| `barometer` | `WGS84_ellipsoid_calibrated` | `altitude_ellipsoid_m` `pressure_pa` | `altitude_variance_m2` |
| `imu` | `body_FRD` | `specific_force_mps2[3]` `angular_rate_radps[3]` | — |
| `vehicle` | — | `flight_phase` `tilt_deg` `rotor_radps` `grounded` | — |

- 고도는 WGS84 타원체 기준 미터입니다. 기압 고도도 같은 기준으로 보정한 값을 보냅니다.
- 속도는 북·동·아래(NED) m/s, 기체 축은 앞·오른쪽·아래(FRD)입니다.
- 분산은 0.000001 이상이어야 합니다. 모르면 장비의 정격 오차를 제곱해 넣습니다.

### `intent`

```json
{"phase": "cruise", "target_index": 0, "policy": {},
 "waypoints": [{"start": [37.5259, 126.927, 450.0], "end": [37.5126, 127.1026, 450.0], "speed_mps": 45.0, "phase": "cruise"}]}
```

`waypoints`는 지금 구간부터 남은 구간(1000개 이하)이고 각 점은 `[위도, 경도, 타원체 고도]`입니다.
`target_index`는 그중 지금 향하는 구간의 번호입니다. 계획을 모르면 `waypoints`를 `[]`로 보냅니다.

## 5. `GET /api/v1/operations` (선택)

운항 보고와 계획이 없으면 `{"schema_version": 1, "available": false}`만 답합니다.
보내려면 AeroDT 저장소의 `communication/external/physical_operations.py`가 검사하는 형식을 따릅니다.

## 6. 참조 송신기로 먼저 확인하기

```
python reference_sender.py --host 0.0.0.0 --port 8770 --aircraft 6
```

1. 송신 PC에서 위 명령을 실행합니다(Python 3.9 이상, 추가 설치 없음).
2. AeroDT의 OperationalTwin → 운용 트위닝 → 연결에서 송신 PC의 주소와 포트를 넣고 연결합니다.
3. 수신 중으로 바뀌고 기체 6대가 보이면 망과 방화벽은 정상입니다.
4. `reference_sender.py`의 `Fleet.state`를 실제 관측으로 바꿉니다.

## 7. Twin이 거부하는 경우

| 경우 | Twin의 처리 |
|---|---|
| 형식·범위가 맞지 않는 패킷 | 그 패킷만 버리고 "거부"로 셉니다 |
| 같은 `process_id`에서 같거나 작은 `sequence` | 버리고 "중복"으로 셉니다 |
| `sequence`가 건너뜀 | 받되 건너뛴 수를 "누락"으로 셉니다 |
| 2초 넘게 새 GNSS 관측이 없음 | 마지막 상태를 유지하고 "지연"으로 표시합니다 |
| 응답 없음·오류 | 1~4초 간격으로 다시 연결합니다 |
