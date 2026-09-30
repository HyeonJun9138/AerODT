# 81 서버 자원 조정 및 검증

## 적용 상태

**2026-09-28 20:04 KST, 운영 포트 8766 적용 완료.** 사용자 재확인 요청 시 기존
서버가 종료된 것을 확인하고 Windows 정식 관리자 실행(`RunAs`)으로 공식 launcher를
시작했다. 새 서버 PID 7400은 모든 인터페이스에서 응답한다. 실행 기록
`20260928T110405Z-8ce7eaf5/manifest.json`에서 24작업자·3072 MiB 캐시를 확인했다.
로컬/공개 IP health, 지형·건물 인증 endpoint, 브이월드 위성/일반 타일 모두 HTTP 200,
새 서버에서 실제 Cesium/UAM 지도·항로 표시와 브라우저 오류 로그 0을 확인했다.
12개 동시 클라이언트도 HTTP 48건·WebSocket 48프레임을 오류 없이 받았다.

초기 일반 계정의 AccessDenied는 남아 있지만 공식 서버를 관리자 권한으로 기동해
인증정보를 정상 읽도록 했다. 자격 증명 ACL, 방화벽, 자동 실행 작업은 변경하지 않았다.
새 운항을 시작하지 않았으며 현재 운항 상태는 idle이다.

후속 재시작은 실행 중인 운항 영향을 확인한 뒤, 저장소 루트의 **관리자 PowerShell**에서:

```powershell
.\project_support\environment\web_venv\Scripts\python.exe -m user_application.apps.web_dashboard.launcher --restart --no-browser
```

기존 서버의 실제 소유 계정에서 실행해야 할 수 있다. 실행 후 `/api/health`의 ready와
최신 `data/workspace/logs/runs/<run-id>/manifest.json` 안 `metadata.resource_budgets`를
확인한다. 기존 비행이 생겼다면 먼저 종료 영향을 판단한다. 별도 QA 서버는 검증 후
종료하며 운영 포트·자동 실행 작업·방화벽·자격 증명의 ACL은 변경하지 않는다.

## 하드웨어와 조정

- i9-14900K: 24 물리 코어, 32 논리 CPU.
- 물리 메모리 137,193,123,840 bytes, NVIDIA RTX 4090 약 24 GiB VRAM.
- native 물리 작업자: 종전 상한 8 → 이 호스트 자동 24. 명시 배포 값은 최대 64,
  실제 CPU affinity 범위 안에서만 사용한다. 기본은 웹/PSU/변환용 CPU 여유를 둔다.
- 공유 응답 캐시: 3D 타일 96 → 2048 MiB, 지도 영상 24 → 512 MiB,
  GLB 32 → 512 MiB. 총 상한 3072 MiB. 시작 즉시 RAM을 예약하는 방식이 아니다.
- 지도 영상 항목 상한 2048 → 32768. 바이트·항목 상한, TTL, 요청 합치기 및
  취소 격리는 유지한다. GLB의 Range/ETag/HEAD 응답도 기존 계약을 유지한다.
- Uvicorn은 한 프로세스다. World를 복제하지 않으며 native 기체 계산만 병렬이다.
- 4ms 적분과 최대 0.2초 논리 스텝, 결과 확정 순서, 공급자 동시 요청 제한 유지.

## 실측 결과

원자료는 `data/workspace/performance/server_81_tuning_20260928/`에 있다.
실행 중인 다른 프로그램이 있어 단독 하드웨어 최대 처리량을 뜻하지 않는다.

| 시험 | 8 작업자 | 24 작업자 | 확인 |
|---|---:|---:|---|
| 독립 native 200대, 준비 30초+측정 120초, 2회 | 15.955배 평균 | 16.936배 평균 | 약 +6.1%, 모든 최종 상태 해시 동일 |
| 실제 115대 계획, 준비 300초+측정 120초, 1회 | 7.463배 | 7.608배 | 약 +2.0%, 상태·사건 해시 동일 |

독립 native의 32작업자는 평균 17.536배였다. 기본 24개는 최대 32개보다 약 3.4%
낮은 처리량과 CPU 여유를 교환한다. 12/16개 반복 중 일부는 다른 검사와 겹쳤으므로
그 값만으로 CPU 자체 성능 순위를 주장하지 않는다. 8/24/32개 비교 원자료를 보존했다.
통합 구간 끝 공중 32대, 등록 115대, 출발 43편, native 실패와 문제 0,
기록 대기 큐 종료 시 0이다. 전체 3754편을 완료한 장기 검증이 아니다.

4개 GLB 재방문을 32/512/512/32 MiB 순으로 교차한 ASGI 시험에서:

- 32 MiB: 반복 파일 읽기·압축 4회, 0.860/0.869초.
- 512 MiB: 반복 파일 읽기·압축 0회, 0.117/0.118초, 실제 상주 응답 약 87.4 MiB.
- 이 결과는 서버 내부 캐시 작업이며 원격 회선의 로딩 속도를 보장하지 않는다.

## 검증

집중 Python 92 PASS: 자원 예산, 작은 RAM/CPU, 잘못된 구성, native 병렬 동등성,
작업자 해제, 예측 병렬, VWorld 캐시/로딩 경로, GLB 압축/Range/ETag, WebSocket,
도메인 구성 및 UAM 최종 착륙 권한(2/24작업자) 검증. XML: `final_focused.xml`.
변경 전 해당 초기 집중 시험 36 PASS. 브라우저 코드는 이번 작업에서 수정하지 않았다.
기존 전체 Node baseline은 2527 PASS/11 FAIL이며 이번 작업의 신규 실패로 기록하지 않는다.
`git diff --check`도 통과했다.

```powershell
.\project_support\environment\web_venv\Scripts\python.exe -m pytest -q project_support/tests/web_live/test_resource_budget.py project_support/tests/web_live/test_tick_offload.py project_support/tests/web_live/test_entry_forecast_parallel.py project_support/tests/web_live/test_vworld_imagery_cache.py project_support/tests/web_live/test_buffered_models.py project_support/tests/web_live/test_domain_structure.py project_support/tests/web_live/test_web_app.py project_support/tests/web_live/test_vworld_loading_lanes.py project_support/tests/web_live/test_multi_flight_native.py project_support/tests/validation project_support/tests/tools/test_simulation_speed_benchmark.py
```

`server_resource_probe.py`로 별도 변경 서버(127.0.0.1:18766)와 기존 서버의 공개 IP
주소 각각에 12개 동시 접속을 만들었다. 각각 HTTP 48건과 WebSocket 48프레임 성공,
모델 본문 해시 동일, HTTP 오류 0이다. 테스트 요청은 읽기 전용이다.
같은 컴퓨터에서 공개 IP로 접속한 시험이며 다른 물리 PC/외부 회선 성능 검증은 아니다.

기존 81 서버의 실제 Cesium/UAM 위성영상·항로 화면을 별도 Codex 브라우저에서 확인했다.
브라우저 오류 로그 0, 이 브라우저에만 기존 고화질 프리셋을 선택했다(96개 3D 모델,
1536개 지형 타일, 목표 60 FPS). 화면 관측은 약 30~32 FPS였으며 60 FPS 달성을
주장하지 않는다. 새 서버는 health와 HTTP/WS, manifest 자원 예산을 확인했지만
초기 일반 권한 격리 서버는 credentials 읽기 거부 때문에 지형 인증 준비 화면에서 멈췄다.
이후 위의 관리자 실행 운영 서버에서는 같은 인증 endpoint와 실제 지도 표시까지 확인했다.
적용 후 원자료는 `deployed_health.json`, `deployed_connections.json`, `deployed_tiles.json`이다.

## GPU 및 남은 한계

Cesium WebGL은 접속한 브라우저의 GPU로 렌더링한다. 서버 RTX 4090이 다른 PC의
화면을 대신 그리지 않는다. 현재 Cesium의 고성능 GPU 선호 기본 경로와 브라우저별
품질 설정을 유지한다. 관련 API는 [Cesium Scene](https://cesium.com/downloads/cesiumjs/releases/1.93/Build/Documentation/Scene.html)과
[WebGL context 옵션](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext)에 설명되어 있다.
이번 작업은 CUDA 물리 구현이나 Windows 전력·GPU 드라이버 정책 변경이 아니다.

Python 직렬 운항 판단, 기록 큐의 무제한 크기, 기존 시험 실패는 남아 있다.
장시간 4배속·200/400대 통합 운항, 열 제한, 외부 회선 및 다양한 클라이언트 GPU는
미검증이다. RAM 예산은 시작 시 정하므로 서버를 옮기거나 재시작하면 다시 계산한다.
