# UAM 설계 보고서 산출 검증

Env Setting에서 저장된 시설과 항로를 통합 또는 개별 종류의 Word 보고서와 그림·좌표 ZIP으로 추출한다. [사용법](../uam_design_reports.md)과 [API ADR](../adr/20261007_design_report_exports.md)을 함께 제공한다.

## 자동 시험

```powershell
project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_design_reports.py project_support/tests/web_live/test_routes.py project_support/tests/web_live/test_exports.py project_support/tests/web_live/test_vertiport.py project_support/tests/validation/test_final_arrival_authority_native.py -q
node --test project_support/tests/web_live/browser/*.test.mjs
git diff --check
```

- Python 189 PASS, 기존 Starlette/httpx 의존성 경고 1개. 포함된 신규 보고서 시험 18 PASS.
- Node 2,602개 중 2,593 PASS, 신규 보고서 10 PASS. 수정 전 2,592개 중 2,583 PASS였으며 기존 실패 9개의 정규화된 이름이 동일하다.
- 버전 일관성, 선택 범위, 미연결 지점 보존, CSV 수식 이스케이프, PNG 검사, 파일 경로와 입력 경계, 동시 생성 제한, 실제 DOCX/ZIP 왕복, 비활성 부작용 및 취소·늦은 응답 정리를 검사했다.
- 통합 시험에서 발견한 audit 콜백 인자 충돌을 수정했다. Word 렌더 검수에서 고정 줄 높이로 그림이 잘리던 문제와 긴 세로 지도의 페이지 이탈을 수정했으며 그림 높이/줄 간격 검사에 반영했다.

## 실제 화면과 산출물

사용자 설계 파일을 별도 작업 폴더에 복사하고 loopback 18776에서 실제 앱을 실행했다. 비행 시작·허가·reset을 호출하지 않았다.

- 전체 28곳, FATO 96개, 주기장 212개, 항로 지점 246개, 연결 486개. 수도권과 울산 항로망 및 미연결 지점이 각각 보존된다.
- 실제 3D 28개, 50쪽 DOCX, PNG/SVG·CSV·JSON·GeoJSON 등을 포함한 128파일 ZIP. Word와 ZIP 다운로드 성공 및 모든 manifest 해시/바이트 일치.
- 울산 실증 그룹 3곳의 항로 전용 생성 성공, 추가 3D 파일 없음.
- 실제 생성 취소 후 임시 보고서 장면 0개, 최종 브라우저 오류/경고 없음.
- 1280×720, 1920×1080, 700×900, 540×900에서 보고서 가로 넘침 없음. 작은 화면은 세로 스크롤로 모든 항목에 접근한다. 기존 공용 상단 버튼의 540px 근접/겹침은 이 작업에서 변경하지 않았다.
- Native Word에서 PDF로 변환하고 번들 `render_docx.py`로 PNG를 생성하여 최종 50쪽을 모두 검수했다. 그림 잘림·표 넘침·한글 누락·의도하지 않은 페이지 분리 없음. Windows 번들에는 LibreOffice가 없어 Word 변환을 사용했으며 운영 생성 기능에는 Word가 필요하지 않다.

통합 증거는 `data/workspace/logs/runs/20261007T053755Z-325a7fb0/evidence.json`, 문서와 화면 증거는 `data/workspace/design_report_review/qa`, 최종 통합 보고서는 `data/workspace/design_report_review/reports/design/644382b2508b42f68d1f9efb5fbe02a2`에 있다. 실패한 초기 생성물도 별도 UUID로 보존한다.

## 적용과 한계

의존성은 웹 대시보드 requirements와 저장소 web_venv에 반영했다. 검증용 탭·viewport·서버는 정리했다. 사용자 8766 서버는 확인 당시 미실행이었으며 시작·중지·재시작하지 않았다. 다음 서버 실행 후 새 화면을 열면 기능이 표시된다.

시·군은 저장 경계에 대한 좌표 판정값이고 확정 주소가 아니다. 보고서는 계획망과 지면 0m의 설계 모델을 기록하며 비행 승인·실측·지형 장애물 여유를 검증하지 않는다. 서버가 문서 조합을 시작한 뒤에는 브라우저 요청 취소와 무관하게 완료 파일이 남을 수 있다. 대량 생성 제한과 Linux 대체 글꼴은 ADR의 범위에 따른다.
