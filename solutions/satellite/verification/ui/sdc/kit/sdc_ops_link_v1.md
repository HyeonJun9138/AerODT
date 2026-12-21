# SDC 운용 연동 규격 v1 (`sdc-ops-link`)

디지털 트윈과 **실행 대상**(위성의 운용 기능을 트윈 밖에서 돌리는 것: EM 또는 검증용 PC) 사이의 약속입니다.

- 실행 대상은 **연산만** 합니다. 위성의 움직임, 링크, 저장, 데이터의 이동은 트윈이 모사합니다.
- 트윈은 위성 한 대의 상황(`input`)을 보내고, 실행 대상은 수행할 명령(`result`)으로 답합니다.
- 트윈은 받은 명령을 모사 안에서 수행하고, 수행 여부를 `ack`로 알려 줍니다.
- 같은 규격을 EM 탑재 운용 SW와 검증용 PC의 운용 SW가 함께 씁니다. 차이는 어디서 도느냐뿐입니다.

## 연결

- TCP. **실행 대상이 포트를 열고 기다리고, 트윈이 접속합니다.** 위성 한 대에 연결 하나.
- UTF-8 JSON, 한 줄에 객체 하나(`\n`으로 끝남). 한 줄은 256 KiB 이하.
- 인증과 암호화가 없습니다. 시험실 내부망에서만 씁니다. 트윈은 이 PC·내부망·VPN 주소에만 접속합니다.
- 연결이 끊기면 트윈이 2초 뒤 다시 접속합니다.
- 모르는 `type`과 모르는 필드는 무시합니다(양쪽 모두). 필드를 더하는 것은 v1 안에서 허용합니다.

## 메시지

| 방향 | `type` | 뜻 |
|---|---|---|
| 트윈 → 대상 | `hello` | `protocol`(`sdc-ops-link`), `version`(1), `satellite_id` |
| 대상 → 트윈 | `hello` | `name`(대상 이름), `software`, `functions`(구현한 운용 기능 이름) |
| 트윈 → 대상 | `input` | 위성 한 대의 상황. 아래 참고 |
| 대상 → 트윈 | `result` | `seq`(답하는 `input`의 번호), `commands`(명령 목록), `status`(선택) |
| 트윈 → 대상 | `ack` | `seq`, `accepted`(수행한 명령의 순번), `rejected`(`index`, `command`, `reason`) |
| 대상 → 트윈 | `status` | 장비 상태. 언제든 보낼 수 있음 |

### `input`

예시는 `input_example_v1.json`에 있습니다.

| 필드 | 뜻 |
|---|---|
| `seq` | 이 연결에서의 메시지 번호. `result`에 그대로 돌려줍니다 |
| `injected` | 사람이 값을 손으로 바꿔 보낸 것이면 `true`. 답은 화면에 보일 뿐 수행하지 않습니다 |
| `step`, `sim_time_s`, `utc`, `run_id` | 모사 단계 번호, 모사 시각(초), 그 시각의 UTC, 실행 식별자 |
| `satellite` | `id`, `latitude_deg`, `longitude_deg`, `altitude_km`, `position_ecef_m`, `velocity_ecef_mps`, `sunlit`, `battery_soc`(0~1) |
| `resources` | `compute_busy`, `storage_used_mb`, `storage_capacity_mb` |
| `links[]` | `to`(이웃 위성 또는 지상국), `kind`(`isl`/`ground`), `available`, `delay_ms`, `loss`(0~1), `capacity_mbps`, `range_km` |
| `neighbours[]` | 위성 간 링크 상대: `id`, `alive`, `compute_busy`, `backlog`(분석 대기 수), `storage_free_mb`, `ground_in_view`, `next_ground_contact_s` |
| `next_ground_contact_s` | 이 위성이 다음에 지상국을 보는 모사 시각. 3시간 안에 없으면 `null` |
| `data[]` | 이 위성이 가진 데이터: `id`, `size_mb`, `created_s`, `target_id`, `state`(`raw`/`analysing`/`kept`/`rejected`), `priority`(`urgent`/`normal`, 같은 링크에서는 `urgent`가 먼저), `replicas`(다른 보유 위성), `moving`, `copying`, `delivered`, 그리고 분석 전이면 `scene` |
| `events[]` | 지난 답 이후 이 위성에 생긴 일(예: `transfer.aborted`) |

`scene`은 관측 모델이 공급하는 영상의 자리입니다. 지금은 영상 대신 설명값(`cloud_fraction`, `objects`, `content: "standin_descriptor"`)이 옵니다.

### `result`의 명령

`commands`의 각 항목은 `command`와 `data_id`를 갖고, 어느 운용 기능의 결정인지 `function`에 적습니다.

| `command` | 더 필요한 필드 | 뜻 | 주로 내는 기능 |
|---|---|---|---|
| `analyse` | `keep`(참/거짓), 선택: `cloud_fraction`, `objects`, `alert`(`urgent`/`normal`: 영상에서 찾은 사건. 이 위성에 그 우선순위의 작은 경보 데이터가 생김) | 영상 한 장의 분석 결과와 선별 | `observation_analysis` |
| `replicate` | `to`(위성) | 다른 위성에 복제 | `storage_placement` |
| `send` | `to`(위성 또는 지상국) | 이웃이나 지상국으로 넘김(보유 이전) | `transmission_control`, `mission_composition` |
| `drop` | — | 이 위성의 사본을 놓음 | `storage_placement` |

`function`은 `mission_composition`(임무 편성), `observation_analysis`(관측 분석), `storage_placement`(저장 배치), `transmission_control`(전송 제어) 가운데 하나입니다.

- 실행 대상이 낸 `analyse`는 **도착한 때 바로 반영**됩니다. 연산에 걸린 시간은 실행 대상의 실제 시간입니다.
- 수행할 수 없는 명령은 아무것도 바꾸지 않고 거절됩니다. `reason`: `unknown_command`, `missing_field`, `not_held`, `already_analysed`, `invalid_verdict`, `busy`, `already_moving`, `analysing`, `invalid_target`, `already_there`, `no_link`, `already_under_way`.
- 한 `result`에 명령은 64개까지 읽습니다.

### `status`

`cpu_load`(0~1), `memory_mb`, `temperature_c`, `clock_unix_ms`. 있는 것만 보내면 됩니다. `clock_unix_ms`로 트윈이 두 시계의 차이를 봅니다. `result` 안의 `status`에 넣어도 됩니다.

## 시간

- 실행 대상이 하나라도 연결되면 트윈은 **실시간**(1배속)으로 돕니다. 매 단계마다 `input`을 보냅니다.
- 답은 늦게 와도 됩니다. 온 다음 단계에 반영됩니다. 5초 안에 답이 없는 `input`은 누락으로 셉니다.
- 응답 지연과 누락률은 시험 결과에 기록되어 요구사항 판정에 쓰입니다.

## 시작하기

`reference_operations_sw.py`가 이 규격의 기준 구현입니다(표준 라이브러리만). 같은 폴더에 `sdc_operating_functions.py`(운용 기능의 기준 규칙)를 두고 실행합니다.

```bash
python reference_operations_sw.py --host 0.0.0.0 --port 47001 --name EM-1
```

`sdc_operating_functions.py`의 `decide(view)`를 실제 운용 SW로 바꾸면 됩니다. 나머지는 그대로 둡니다.
