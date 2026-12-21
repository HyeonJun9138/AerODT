# 편집 위치의 시·군 표시용 경계

`korea_cities_20260701.json`은 서버에 포함된 정적 표시 자료다. UAM 선택 후
브라우저가 한 번 읽고, 커서 위치의 시·군은 공간 색인과 폴리곤 포함 판정으로
즉시 찾는다. 실행 중 인터넷에서 이 경계 자료를 받거나 새로 생성하지 않는다.
동·읍·면·리는 기존 지역명 API가 준비되는 대로 별도로 표시한다.

- 원자료: 통계청 통계지리정보서비스 [SGIS](https://sgis.kostat.go.kr), 공공누리 제1유형.
- 가공 자료: [vuski/admdongkor](https://github.com/vuski/admdongkor), 2026-07-01 버전,
  커밋 `7360288277dfd12d74e54b959c59bdd66f852e3a`, CC BY 4.0.
- 라이선스: [데이터 이용 조건](https://github.com/vuski/admdongkor/blob/7360288277dfd12d74e54b959c59bdd66f852e3a/LICENSE-DATA),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
  [공공누리 제1유형](https://www.kogl.or.kr/info/licenseType1.do).
- AeroDT 가공: 행정동을 시·군으로 통합(특별·광역시의 구는 상위 시로 통합),
  구멍과 섬을 보존한 0.0001도 단순화, 소수점 6자리 좌표. 경계 부근은 대략적인
  위치 안내이며 행정·측량 판단용이 아니다. 해외·바다 등 미포함 위치는 추정하지 않는다.
- 원본 SHA-256: `c01ef44a0eb00978662ba7a6240ccb1da287fb52abd85104a1758969d391132f`.

재생성은 `project_support/tools/web_visualization/build_city_boundaries.py`에 원본
GeoJSON 경로와 출력 JSON 경로를 넘긴다. 빌드 도구만 Shapely 2.1.2가 필요하며,
운영 서버나 브라우저에는 추가 의존성이 없다. 원본 34MB 자료와 빌드 환경은
`project_support/*_work` 같은 Git 제외 경로에 둔다. 원본 URL과 변환 조건은
생성 파일의 `source`에도 기록되어 있다. 버전을 바꿀 때 파일명과 출처·해시,
생성 도구의 검증 상수 및 브라우저 참조를 함께 갱신한다.

본 데이터는 통계청 통계지리정보서비스(SGIS)에서 공공누리 제1유형으로 개방한
행정동 경계를 가공한 것이며(가공: vuski/admdongkor), CC BY 4.0으로 배포됩니다.
추가 통합·단순화: AeroDT. 원자료 및 가공 자료는 정확성·완전성을 보증하지 않습니다.
