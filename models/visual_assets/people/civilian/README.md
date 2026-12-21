# 승객 초안용 사람 11종

Kenney Blocky Characters 2.0 (CC0). a,b,c,e,f,i,j,k,m,p,q.

일상복, 정장, 제복, 안경과 수염 등 외형 변형을 포함한다. 로봇/괴물/닌자는 제외했다. 같은 블록형 몸체의 텍스처 변형이며 서로 다른 인체 체형 모델은 아니다.

각 모델은 대기/걷기/앉기 등 27개 부품별 애니메이션, 약 124~131 KiB, 72 삼각형이다. 원본 키 2.7 좌표 단위는 실측 인체 키가 아니므로 배치 시 보정해야 한다.

GLB 정적 검증과 기본 WebGL 렌더 검증 완료. 애니메이션 재생 및 탑승 연동은 미검증.

## 화면이 그리는 사람 13명 (2026-11-23)

`aerodt_*`: 저장소의 도구(`project_support/tools/visual_assets/build_people.py`)가 만든 배역이다. 승객 8, 지상 요원 2, 터미널 직원, 보안 요원, 조종사.
약 13,800~15,900 삼각형, 620~700 KiB(2026-11-23 둘째 판: 얼굴형·귀·머리카락 결·한국식 머리 모양·몸 굴곡·손가락), 관절 20개, 클립 `walk`·`idle`·`sit`(지상 요원은 `signal`도). 자기 키(m)로 만들어져 있다(`display.native_height`).
화면은 역할에 따라 이 배역을 그리고(`digital_twin/visualization/web/people_cast.js`), 배역이 없을 때만 위의 블록형 사람을 그린다.
결정과 남은 약점: `project_support/docs/adr/20261123_people_and_gate_lounge.md`.
