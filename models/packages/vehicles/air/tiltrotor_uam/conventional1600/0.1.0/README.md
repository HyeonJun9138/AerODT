# 일반 네 로터 틸트 1,600 kg

PC73에서 전달받아 원시 응답을 재현한 `representative1600_v77` H2의 질량,
관성, 로터와 날개를 그대로 사용한다. 자동/수동은 이 패키지를 공유한다.
논문용 H2 원본과 전방 두 로터 틸트 패키지는 별도 선택으로 보존한다.

운용판 변경은 `conventional1600_config.hpp`에 있다. 순항 자세 응답 0.9 rad/s,
수평 가속도 요구 한계 1.5 m/s², 선회 감속 15 m/s, 수동 VTOL 높이 보조 collective 상한
0.95와 변화율 0.3/s, 수평 중립 감쇠 및 물리 단위 접촉 응답을 적용한다.

기본 Python 자동/수동 어댑터는 배포된
`aerodt_uam_pilot_conventional1600.dll` /
`aerodt_uam_manual_conventional1600.dll`을 우선 선택한다.
명시적 경로 및 `AERODT_UAM_PILOT_LIBRARY` /
`AERODT_UAM_MANUAL_LIBRARY`가 우선한다.
실행 중인 서버는 재시작 후 새 모델을 읽는다.

수동 VTOL은 기존 7–13% 미세 상승/하강, 10% 중립 유지, 0% cutoff를 유지한다.
중립 스틱에서는 실제 bank/pitch로 수평 속도를 감쇠한다. 고정익 보조에서는
레버로 최대 55 m/s 속도, pitch로 상승/하강, roll/yaw로 선회를 요구한다.
멀티로터 복귀 요청은 고도를 유지하면서 감속하고 틸트를 복귀시킨다.
위치·속도·자세를 강제로 목표값에 맞추지 않는다.

검증·제약·빌드·재실행·10 kg 복귀 명령은 manifest에 적힌 검증 보고서를 따른다.
55 m/s는 무풍 명목 시험 범위이며 모든 외란/고장 조건을 보장하지 않는다.
