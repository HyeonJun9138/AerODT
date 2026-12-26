# 2026-12-21 AAM 조종 연습 중 바람 변경

## 결정

조종 연습 기체는 지원하는 바람 모드를 구성 응답의 `wind_profiles`에 명시한다.
KP-2A, VoloCity는 기존 런타임을 쓴다. AirTaxi, Joby S4, AMVLab은 수동 비행
라이브러리의 선택적 C 진입점을 확인한다. 지상 관측소 기상이나 별도 임무가
바람을 소유한 경우 연습용 바람으로 덮어쓰지 않는다.

## 호환성과 단위

- `int aerodt_manual_set_wind_v1(void* handle, double north, double east, double down)`은
  한 수동 비행 핸들의 런타임에 유한한 NED 속도(m/s)를 전달한다. 성공 시 1,
  실패 시 0을 반환한다. 핸들, 시계, 조종기, 기존 step 배열의 형식을 유지한다.
- 웹의 기존 시작 설정과 비행 중 `wind` 명령은 풍속 0~15 m/s, 불어오는 방향(도),
  `steady`, `gust`, `veer`를 받는다. 갑판 좌표계는 입출력 경계에서 변환한다.
  변화량은 시뮬레이션 경과 시간으로 계산하고 기체 계산에 반영한다. 일시 정지 중에는 진행하지 않는다.
- 상태의 `live_wind`는 지금 변경 가능한지 나타낸다. `wind`는 현재 풍속,
  선택적 `wind_target`은 돌풍 이전의 설정값이다. 둘 다 `ned_mps`, `speed_mps`,
  `from_deg`를 담고 프로필은 `kind`로 보낸다. 설정값이 없는 이전 응답도 허용한다.
- 기존 라이브러리에 진입점이 없으면 해당 기체는 무풍으로 유지한다. 세 기종의
  수동 비행 타깃을 빌드한 후 `cmake --install <build> --component practice_wind --prefix <release>`로
  `bin/vehicle_models/practice_wind_v1`에 별도 설치할 수 있다. 기존 배포 파일과
  명시적으로 지정한 시험용 라이브러리 경로는 보존한다.
- 2026-12-25부터 비행 모델 폴더는 `bin/vehicle_models` 하나다. 바람을 받는 수동 비행 라이브러리도
  `tools/build_native.py`가 이 폴더에 놓으며 `practice_wind_v1`은 읽지 않는다.

## 검증

`tests/web_live/test_drone_flight.py`에서 다섯 기종의 무풍 및 돌풍 궤적 차이,
비행 중 변경 시각과 설정값, 실제 풍속, 무풍 복귀를 검증한다.
`tests/web_live/browser/drone_studio_frame.test.mjs`에서 화면의 설정과 상태 반영을 점검한다.
