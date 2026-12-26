# models

이 폴더 바로 아래의 `.py`는 경로, 운항 시간표, 버티포트 배치, 지상 이동, 에너지 같은 계산이다. 이름만으로 알기 어려운 하위 폴더는 다음과 같다.

| 폴더 | 들어 있는 것 |
|---|---|
| `include`, `src`, `bindings` | C++ 계산의 선언, 본문, Python과 잇는 부분 |
| `compiler` | 기체 제원(JSONC)을 C++ 실행 설정으로 바꾸는 도구. 빌드할 때 돈다 |
| `demand_reference` | 서울 통행 수요의 출발, 도착 비율. 신경망이 아니라 수요를 만드는 입력 숫자다 |
| `detection_models` | 카메라 영상에서 차, 사람, 새, 비행체를 찾는 신경망. `wide_traffic_v<번호>`는 서버가 가장 높은 번호를 쓴다 |
| `motion_models` | 지도의 항공기, 위성, UAM을 움직이는 운동 모델의 목록(파일 하나) |
| `packages` | 기체와 센서의 제원 묶음. `vehicles`는 기체별 질량, 로터, 제어 값, `electric_lab`은 전기 기체 설계, 나머지 넷은 센서와 센서 보정 값 |
| `prediction_models` | UAM의 다음 15초 경로를 하나로 예측하는 신경망(GRU) |
| `prism_2d` | 주변 기체의 다음 15초를 여러 갈래와 불확실성으로 예측하는 신경망(PRISM) |
| `schemas` | 자산 설명과 설정 파일의 형식 검사 규칙 |
| `visual_assets` | 화면에 그리는 3D 모델 라이브러리. 기체, 위성, 사람, 도시 환경. 전체 목록은 그 안의 `gallery_index.json` |
| `visual_models` | 영상을 다루는 신경망 둘과 표시 규칙 하나. `photoreal_student_v1`은 실사화, `visual_fix_v1`은 GPS가 끊겼을 때의 영상 위치 보정, `satellite_matching.json`은 위성 이름에 3D 모델을 붙이는 규칙 |
