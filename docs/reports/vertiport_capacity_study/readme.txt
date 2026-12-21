고밀도 버티포트 개념설계 분석 자료 / 2026-10-07

결과 폴더
data/workspace/documents/20261007_vertiport_capacity/
  vertiport_capacity_report_20261007.docx : 편집 가능한 26쪽 보고서
  vertiport_capacity_report_20261007.pdf  : 검수한 동일 내용의 PDF
  figures/ : 그림 17개의 PNG 및 SVG
  data/main_runs.csv : 기본 비교 3,360회
  data/sensitivity_runs.csv : 민감도 비교 1,280회
  data/main_summary.csv : 기본 비교의 반복 평균과 95% 신뢰구간
  data/example_7layouts.csv : 배치별 예시 방문 예약 일정
  experiment.json : 기본 가정, 실험 수, 난수 시드
  summary.json : 주요 비교와 그림 설명
  model_validation.json : 자원 예약·시간·방문 대응 불변조건 확인
  sources.json : 문헌 목록과 원문 URL
  qa/content_validation.json : 문서·자료 개수 및 기준선 확인 기록
  qa/visual_review.json : 최종 PDF 26쪽 시각 검수 기록

출력 수치는 실제 비행 기록이나 인증 용량이 아니다. 고정된 예약 정책 P0와
연구자 가정으로 계산한 자원 예약 결과다. 1회는 착륙 또는 이륙 1회이며,
한 방문은 도착과 재출발 2회로 구성된다. 입출구 K는 기본 비교에서는
양방향 공유 섹터의 수다. 전용 입구·출구 비교는 별도의 상한 계산이다.
과부하 상태의 시간당 관측 처리량과 지속 가능한 지연 목표 충족 용량을
구분해야 한다. CSV의 모든 시간 필드는 이름에 표시된 초 또는 시간 단위다.

동일 계산 재현
ZIP을 빈 작업 폴더에 풀고 그 폴더에서 다음 명령을 순서대로 실행한다.
  python project_support/vertiport_capacity_study/capacity_model.py
  python project_support/vertiport_capacity_study/plot_study.py
  python project_support/vertiport_capacity_study/build_report.py
capacity_model.py는 표준 라이브러리만 사용한다. 이 실행은 기존 실험 CSV를
다시 생성하며, 원본 보관이 필요하면 먼저 ZIP을 별도 폴더에 풀어 실행한다.
plot_study.py는 numpy와 matplotlib, build_report.py는 python-docx를 사용한다.
검수 환경: Windows, Python 3.12.3, numpy 2.5.3, matplotlib 3.11.2,
python-docx 1.2.0, Pillow 11.3.0, 맑은 고딕(Malgun Gothic).
문서 편집 환경이나 글꼴이 달라지면 페이지 배치는 달라질 수 있다.
PDF는 Microsoft Word로 내보내고 별도로 렌더링·검수했다.

실험 설계
4 FATO, 주기장 12개, 배치 7종, 입출구 1·2·4·8개, 수요 6수준,
시드 1001~1020의 20회 반복. 기본 비교 3,360회와 민감도 1,280회.
공역 60초, FATO 75초, 회전 600초는 문헌의 인증값이 아닌 공통 가정이다.
8시간의 요청을 생성하고 2~6시간의 도착·출발 이벤트를 집계한다.
지연은 같은 시간대에 요청된 방문을 끝까지 예약한 결과에서 계산한다.
방문별 도착/재출발은 같은 FATO와 섹터를 사용하며 기존 예약은 이동하지
않는다. 나중 요청이 앞 예약의 빈 시간을 이용할 수 있다.

다른 기체나 부지에 적용하려면 실제 점유시간·충돌 관계·다운워시·풍향·
장애물·주기장 조업·OD 수요를 보정해야 한다. 현재 AeroDT PSU 정책을
그대로 실행한 실험이 아니며, 별도로 기록한 native/Cesium 확인은 기존
실행·표시 기준선의 확인이다. 고밀도 비행의 안전성과 처리량 검증이 아니다.

무결성
ZIP 루트의 manifest.json은 수록 파일별 바이트 수와 SHA256을 포함한다.
package_study.py가 ZIP CRC와 모든 파일의 해시를 읽어 재검증한다.
qa/package_validation.json은 ZIP 외부에 생성되는 최종 포장 검증 기록이다.
