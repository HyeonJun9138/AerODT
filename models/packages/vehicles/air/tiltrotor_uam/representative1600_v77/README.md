# 1,600 kg 연구용 쿼드 틸트로터 선택 구성

기존 `aerodt_airtaxi` 10 kg 패키지를 변경하지 않는다. 기존 loader의 결과에 이 폴더의 `representative_config_v77.hpp`에 정의된 `ApplyRepresentativeConfig(config)`를 명시적으로 적용하면 대표 1,600 kg 기체와 보정 제어가 선택된다. 초기 위치와 자세는 호출자가 정하며 물리 적분 중 상태를 덮어쓰지 않는다.

물리 및 제어 설정의 단일 실제 출처는 헤더이다. 기본 공개모듈의 rotor/wing 토폴로지, 계수와 native physics/mixer/actuator 경로를 유지하며 질량과 관성, 추력 여유, 주익 면적 등을 v02 대표 제원으로 구성한다. `UamRuntimeConfig::model_based_tiltrotor_control`이 true일 때만 힘평형과 실제 틸트 및 동압 기반 제어권한 보정을 적용한다. false인 기존 구성은 원래 SimpleFlight를 사용한다.

검증 범위: 4 ms native 4축 계단 및 양방향천이, 역방향/회전좌표/다른고도·속도5사례, 1/2 ms 세분화, native 회귀13개. 통합 운항 결과는 해당 실행 manifest를 별도로 확인한다. 모든 비행영역의 안정성 또는 실제항공기 적합성을 뜻하지 않는다. 추력계수와 구동기 지연은 공개 소형모듈 설정을 유지한 연구용 근사이다.

설정을 적용한 다음 startup throttle/ramp, mass, PID 또는 천이속도를 다시 덮어쓰면 검증된 동일 구성이 아니다. 단독 하네스와 통합 bridge가 공유하는 원본 header 지문은 manifest.json에 기록되어 있다. 네이티브 라이브러리는 동일 소스판으로 함께 빌드해야 한다.
