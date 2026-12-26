# 통합 운용과 단일 비행의 출발지 기상 입력

2026-12-13. 통합 운용의 가시화와 FastPhysics 비행 시험을 위한 결정.

## 입력과 재현

새 임무의 선택 항목 `flight_weather`는 `version: 1`과 아래 여섯 개의 유한한 실수로 구성한다.
빈 입력은 이 기능을 쓰지 않는다. 이 경우 기체 패키지의 기존 밀도와 바람이 유지된다.
명시적으로 표준 기상을 보내면 출발지에서 1.225 kg/m³이고 상승할 때 달라진다.
도착지에서 다시 출발할 때는 그 출발지의 지상 조건으로 해석한다. 전체 운용에 같은 지상 조건을 부여하는 균일장 가정이다.

| 필드 (고정 순서) | 단위와 정의 | 모사 입력 범위 |
|---|---|---|
| temperature_c | 출발 기체 중심 고도에서의 기온 °C | −45…50 |
| pressure_hpa | 같은 위치의 현지 기압 hPa | 650…1080 |
| wind_north_mps | 북쪽으로 부는 바람 m/s | 수평 풍속 12 이하 |
| wind_east_mps | 동쪽으로 부는 바람 m/s | 수평 풍속 12 이하 |
| rain_mm_h | 강우량 mm/h | 0…100 |
| snow_water_mm_h | 눈의 물 환산 강수량 mm/h | 0…15 |

범위는 시험 입력을 제한하기 위해 정한 값이다. 기체 운용한계를 뜻하지 않는다.
재생 시나리오에 저장된 조건은 외부 날씨 조회나 화면 설정 갱신으로 바꾸지 않는다.

## 동역학

- 출발점 기준 높이 h는 NED 초기 z와 현재 z의 차이다. 기온 T₀는 K, 기압 P₀는 hPa이다.
  건조 공기 근사 ρ = 1.225 × P₀/1013.25 × 288.15/T₀ × (1 − 0.0065h/T₀)^4.25588.
  대류권 근사 외삽은 −2000…11000 m에서 제한한다. [NASA 대기 모형](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/earth-atmosphere-equation-metric/)과 [상태 방정식](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/equation-of-state/)을 참고했다.
- 초기화 직후 및 적분과 센서 갱신 사이에 환경을 구한다. 기체·날개·로터와 추력 배분기, 모델 기반 제어기가 같은 값을 사용한다. 기존 순서와 직전 스텝의 구동기 힘 적용 시점은 유지한다.
- [강우로 인한 운동량 전달](https://ntrs.nasa.gov/citations/19800006799)을 단순화한다. 물 1 mm/h는 1/3600 kg/(m²·s)이다. 눈은 [물 환산량](https://forecast.weather.gov/glossary.php?word=water+equivalent)으로 받는다. 낙하 속력 v는 [비](https://ntrs.nasa.gov/api/citations/20180002207/downloads/20180002207.pdf#page=15) 6.5 m/s, [눈](https://acp.copernicus.org/articles/25/16729/2025/acp-25-16729-2025.html) 1.2 m/s로 가정한다. 실제 분포는 입경과 입자 상태에 따라 다르다.
  질량 농도 C = 강수량/(3600 v), 상대 속도는 지상 속도에서 공기 속도와 NED 하향 낙하 속도를 뺀 값이다.
  등가 항력면에서 법선 충돌 속력 u가 양수인 면에 −n C A u² 및 r×F를 더한다. 접선 미끄럼을 허용한다.
  [특정 익형의 강우 시험 결과](https://ntrs.nasa.gov/citations/19920012453)를 다른 기체에 그대로 이식하지 않는다. 결빙·수막·쌓인 눈·습도·돌풍·배터리 열화·젖은 지상 접촉은 이 근사의 범위 밖이다.
  성능과 안전을 인증할 수 있는 모델이 아니다.

## 실행 경계

- 새 단일 비행과 수동 비행은 계획을 만들 때 `request.flight_weather`를 보관한다. 저장된 계획은 실행 시 덮어쓰지 않는다. 단일 비행은 정상 완료 시 결과에 출발 밀도도 남긴다. 기상 선택 시 운동학 재생으로 자동 전환하지 않는다.
- 하루 운항은 `/api/simulation/scenario/control`에서 제어권 확인 후 처음 보낸 `play`의 `flight_weather`를 기록한다. 정지 후 이어서 볼 때는 바뀌지 않고 하루가 이어질 때도 유지한다. 초기화는 새 출발을 준비한다. 별도 연구용 `/api/v1/integrated-operations/start`에서는 보관한 계획 사본에만 기상을 적용하며 해당 실행의 재생 초기화는 조건을 유지한다(이 주소는 2026-12-24 정리 때 뺐다).
- 원래 설정과 모델 고정값은 그대로 둔다. 운항 중인 핸들이 없을 때만 샘플을 바인딩한다. 동일한 출발 기상을 실제 조종과 경로 사전 비행에 전달하고 예상 시간 캐시 키를 분리한다. 평상시의 명목 시간표와 지상 점유 시간은 별개다.
- C++ 실행기에서 선택 행 `weather_v1 T P N E R S`를 한 번 받고 적용 시 `weather_v1 rho`를 처음에 출력한다. 오류나 누락은 결과로 인정하지 않는다. 기존 행 형식은 유지된다.
- 선택형 C 심볼 `aerodt_pilot_create_weather_v1`은 기존 tuned 인수 뒤에 `const double* weather, int count`를 덧붙인다. `aerodt_manual_create_weather_v1`은 yaw 뒤에 같은 두 인수를 받는다. 길이는 6이다. 기존 ABI 번호와 상태 배열은 바뀌지 않는다. 틸트 계측 v1의 표시 명령만 계약상 0…1로 제한한다. 과거 모델의 방향 트림이 음수여도 원본 목표각·실제 각도·각속도와 물리는 그대로다.
- `cmake --install <build> --config Release --prefix project_support/build/aerodt/windows-release --component uam_weather`로 기상용 4종 × 3개 실행 파일을 `bin/vehicle_models/flight_weather_v1`에 설치한다. 기상 미지정 시 이전 검색 순서를 유지한다. 명시한 `AERODT_NATIVE_MODEL_DIRECTORY`는 항상 우선이다. 선택한 모델의 설치본이 확장을 지원하지 않으면 준비 단계에서 알린다.
- 2026-12-25부터 비행 모델 폴더는 `bin/vehicle_models` 하나다. 모든 모델이 기상을 받으므로 따로 설치하지 않는다(`tools/build_native.py`가 채운다).
