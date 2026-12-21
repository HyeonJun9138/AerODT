# 설계 보고서 산출과 불변 추출 범위

- 상태: 채택
- 날짜: 2026-10-07

## 문제와 결정

Env Setting에 저장된 버티포트·항로를 보고서용 그림과 좌표로 다시 수작업 추출해야 했다. UAM 전용 설계 보고서 탭에서 통합/버티포트/항로 보고서를 선택하고, 그룹 또는 개별 시설을 선택해 Word와 그림·좌표 ZIP을 만든다.

Application의 `domains/uam/design_reports.py`가 두 설계 저장소의 버전 전후를 검사하며 복사한다. 파생 형상과 FATO는 기존 Model Library가 계산한다. 동일 revision의 설계 복사본만 보고서에 사용한다. 브라우저는 별도 흰 배경 렌더러로 실제 VertiportLayer의 PNG를 생성하며 운항 지도·시계·카메라·runtime 상태를 수정하지 않는다. 도메인 또는 창을 떠나면 렌더러와 요청을 정리한다.

## HTTP v1

- `GET /api/simulation/design-reports/catalog`: 저장 시설 목록, 개수, 한 번에 선택 가능한 시설 수.
- `POST /api/simulation/design-reports/snapshot`: `{kind: combined|vertiports|routes, title?: string, port_ids?: string[]|null}` → 스냅샷과 SHA256 revision. null은 전체, 빈 배열/중복/없는 ID는 거부한다.
- `POST /api/simulation/design-reports/build`: 같은 선택, revision, 시설 ID별 base64 PNG images. 항로 전용은 images가 비어 있어야 한다. 새 설계 복사본의 revision이 다르면 409; 생성 중이면 503; 잘못된 입력은 422. 요청은 최대 64 MiB, 시설 64곳, 지점 10,000개, 연결 20,000개로 제한한다. 그래프 범위와 그림 누락을 검사하며 오류를 정상 빈 문서로 처리하지 않는다.
- 성공 응답의 `word_url`, `assets_url`: UUID 경로의 완성된 DOCX / ZIP 파일 다운로드. 허용된 UUID와 두 파일 종류만 접근한다. `Cache-Control: no-store`. 완료 marker가 없는 부분 파일은 공개하지 않는다.

그림 생성 중 설계가 바뀌면 다시 생성해야 한다. build 검증 직후의 후속 설계 변경은 이미 복사한 보고서에 영향을 주지 않는다. 개별 시설 선택에는 선택 FATO에서 도달하는 전체 항로 지점 구성요소를 포함하며 미선택 시설 FATO는 제외한다. 전체 선택은 고립 지점도 포함한다. 서로 분리된 연결망은 별도 지도로 그린다. 위도 임계값이나 도시 이름으로 항로를 분할하지 않는다.

## 파일과 의존성

Data의 `DesignReportFiles`가 `data/workspace/reports/design/<uuid>`의 완성 파일과 manifest를 소유한다. Application은 메모리에서 표·그림을 조합하고 Data에 완료된 바이트를 전달한다. RunLogger를 사용하는 기존 audit 콜백에 생성 사건을 남긴다. `python-docx`, `matplotlib`는 웹 대시보드 requirements에 추가하며 Word/LibreOffice, Codex의 런타임, 외부 브라우저 자동화 도구 없이 운영할 수 있다. 한글 렌더링은 서버의 맑은 고딕 또는 Noto Sans CJK/NanumGothic을 요구한다.

ZIP에는 DOCX, PNG/SVG, 원본 정밀도의 CSV·JSON·GeoJSON, SHA256 manifest와 출처를 포함한다. CSV의 사용자 문자열은 수식 시작 문자를 이스케이프하고 원본은 JSON에 보존한다. SVG 글꼴은 경로로 내보내 다른 컴퓨터에서도 한글을 유지한다. 생성 중 작업은 서버당 한 개이며 matplotlib의 전역 렌더러 상태를 공유하지 않는다.

## 해석과 한계

자료는 저장된 설계망이며 운항 완료/인증/장애물 여유를 주장하지 않는다. 시설 좌표는 모델과 같은 로컬 위경도 근사식이다. 시·군 참고 위치는 기존 저장 행정경계로 판정하며 확정 도로명/지번주소가 아니다. 외부 역지오코딩의 대량 호출이나 이전 보고서의 주소 캐시를 새 좌표에 재사용하지 않는다. 3D는 지면 기준면 0m와 흰 배경이며 도시·지형을 제외한다. 완성 보고서는 과거 추출물로 보존하고 현재 설계 상태를 대체하지 않는다.

검증 범위는 설계 변경 충돌, 선택과 연결망 보존, 입력·다운로드 경계, 실제 Word/ZIP 파일, 도메인 비활성 및 취소 정리, 실제 Cesium 렌더와 반응형 화면, 기존 UAM 임무 회귀를 포함한다.
