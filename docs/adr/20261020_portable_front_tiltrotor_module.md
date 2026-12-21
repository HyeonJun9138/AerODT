# KP2A 전방 틸트 단일 기체 외부 전달 경계

2026-10-20. 사용자 요청은 현재 전방 틸트 제원·비행 특성·KP2A 외형을 별도 폴더와 ZIP으로
옮겨 외부에서 사용하는 것이다. 운영 모델이나 기본 서버 설정을 변경하지 않는다.

## 결정

`project_support/tools/export_front_tiltrotor_module.py`가 현재 working tree의 native
의존 폐쇄집합과 선택된 `front_tiltrotor_uam/0.2.0` 상속 모델을 복사한다.
템플릿은 동역학이 아니라 독립 CMake 조립, Python/C 연결 예제, 설명, 조회용 제원 추출기,
오프라인 관측 뷰어다. 생성물은 `data/workspace/exports`에 둔다.

기체 파라미터는 원본 model package, allocation은 기존 SimpleFlightMixer,
실제 상태는 기존 runtime이 계속 소유한다. 기존 C ABI와 snapshot 배열을 바꾸지 않는다.
외부용 `MakeKp2aResearchConfig()`는 기존 네 단계 설정 합성을 호출하는 편의 factory다.
`effective_model.json`은 compiled 설정 조회 결과이며 새로운 runtime model format이 아니다.
전달 폴더의 `module.json` schema_version 1은 외부 도구가 모델·외형·ABI·검증 파일을
찾는 경로 manifest이며 라이브러리의 기체 파라미터나 속도 제한을 변경하는 설정 파일이 아니다.

Python public wrapper는 묶음 상대 경로의 front operational DLL만 명시적으로 선택한다.
원래 10 kg 또는 quad DLL로 fallback하지 않는다. Windows x64 바이너리를 새 소스 복사본에서
빌드하고 static CRT를 사용한다. 타 OS는 같은 C++20 소스 빌드 경로로 제공하되 실행 미검증으로 적는다.

KP2A current flight GLB와 distant GLB를 포함하고 원본 metadata/attribution을 보존한다.
외부 진입 manifest는 제공 파일만 가리킨다. 기존 RotorObservationPose가 로터 ID를
각 나셀에 연결하여 실제 틸트와 RPM을 사용하며 뒤쪽 로터의 0°/계속 가동을 보존한다.
Cesium 1.143.0 공식 배포본은 npm SRI로 검증하고 생성물 안에만 포함한다.

## 검증

복사 소스 Release 빌드, 기존 native 회귀, 독립 자동·수동/AP·130 kt 실행,
GLB 자립성·ID 매핑·무결성, 실제 Cesium 화면, 압축 해제 후 별도 경로 실행으로 확인한다.
생성물의 provenance와 SHA-256으로 미커밋 소스까지 구별한다.
실패 로그를 보존하며 새로운 넓은 운용 범위 검증 또는 제조사 모델 인증으로 확대하지 않는다.

검증 그래프에서 수동 역천이 중 약 32.5 m 고도 손실을 발견했다. 복귀 후 고도만 확인하던
초기 smoke 판정과 분리하여 5 m transient 기준을 검사하고 미통과로 보존한다.
ZIP 전달 성공을 비행성능 전체 합격과 동일시하지 않는다. 기존 모델을 수정해 숨기지 않고
README 첫 부분, 제원 설명 및 machine-readable acceptance 결과에 같은 제한을 표시한다.
