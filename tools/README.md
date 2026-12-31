# tools

서버와 따로 돌리는 도구다. 저장소 루트에서 가상환경의 Python으로 실행한다. 쓰는 법과 인자는 각 파일의 첫머리나 `--help`에 있고, 하위 폴더의 자세한 설명은 아래 링크에 있다.

```powershell
$python = ".\data\workspace\environment\web_venv\Scripts\python.exe"
& $python tools/simulation_speed_benchmark.py --help
```

`import_radio_area`, `review_conditioned_dem`, `calibrate_native_uam`, `calibrate_uam_energy`, `verify_operations_diagnostics`는 `& $python -m tools.import_radio_area --help`처럼 `-m`으로 실행한다.
지형 보정 도구(`condition_dem`, `review_conditioned_dem`)는 `terrain_build_requirements.txt`를 설치한 Python이, `import_uam_prediction_models`, `verify_uam_prediction_models`, `setup_camera_detection`은 torch가 있는 Python이 필요하다.
`setup_camera_detection`, `capture_pilot_failure`, `make_case_folding_table`, `make_unicode_tables`는 인자를 받지 않아 부르면 바로 일을 시작한다.

## 빌드와 배포

| 도구 | 하는 일 |
|---|---|
| `build_calculation.py` | 프로그램이 불러오는 C++ 계산 빌드. 하나만 또는 전부([C++ 계산](../docs/architecture/native_calculations.md)) |
| `build_native.py` | CMake로 비행 모델과 C++ 시험까지 전체 빌드 |
| `build_web_modules.mjs` | 첫 접속 때 브라우저가 요청하는 화면 파일 묶기 |
| `generated_sources.py` | 기체 제원에서 만드는 C++ 소스. `build_calculation.py`가 부른다 |
| `make_case_folding_table.py`, `make_unicode_tables.py` | `foundation/src/text`의 유니코드 표 생성 |
| `export_solution.py` | 솔루션이나 모듈 하나에 필요한 파일만 묶기([솔루션 레지스트리](../docs/architecture/solution_registry.md)) |
| `package_dashboard.py`, [`deployment/dashboard`](deployment/dashboard/README.md) | 서버 이미지 묶음 준비와 서버 운영 안내 |
| `server_watch.py`, `install_server_watch.ps1` | 8766 서버를 로그인할 때와 10분마다 점검해 켜 두기, Windows 등록 |
| `server_watch_icons/make_icons.py` | 바탕화면의 서버 켜기, 끄기 아이콘 생성. Pillow가 필요하다 |
| `credentials.ps1` | 이 컴퓨터의 인증키 상태 보기와 가져오기 |
| `write_development_log.ps1` | 개발 기록에 한 줄 추가 |

### 웹 화면 파일 준비

첫 접속이 잦은 서버는 배포할 소스에서 다음 명령을 실행한다. Windows에서 저장소 루트를 기준으로 한다.
첫 명령은 빌드 도구를 설치할 때 한 번만 필요하다. 웹 소스를 변경하면 두 번째 명령으로 다시 빌드한다.

```powershell
npm.cmd install --prefix data/workspace/build/web_modules --ignore-scripts --no-audit --no-fund --no-save --no-package-lock rollup@4.59.0
node tools/build_web_modules.mjs
```

배포에는 `data/workspace/build/web_modules/public`의 이번 `manifest.json`과 그 안의 `files`에 적힌 파일만 함께 둔다.
서버는 시작할 때 목록을 읽고, 페이지를 열 때 원본과 맞는지 확인한다. 원본이 달라졌거나 필요한 파일이 빠졌으면
기존 모듈 주소를 사용한다. 빌드 도구와 Node.js는 실행 서버에 필요 없다. 변경된 빌드는 다음 정상 시작부터 적용된다.

지도 엔진과 3D 렌더러를 서버에서 직접 제공하려면 배포 전에 인터넷에 연결된 빌드 PC에서 준비한다.

```powershell
python tools/deployment/dashboard/browser_packages.py install data/workspace/build/browser_packages
```

처음 설치할 때는 빈 경로를 쓴다. 라이선스 파일을 포함한 결과 폴더 전체를 같은 위치에 두고 서버를 시작한다.
설치 도구는 패키지 무결성을 확인한다. 서버는 시작할 때 Cesium, Three.js와 부가 모듈, MP4 묶음 도구별로
공개할 파일의 경로와 내용이 고정된 버전과 맞는지 확인한다. 없거나 불완전한 묶음은 기존 외부 주소를 쓴다.
사용 중인 파일은 덮어쓰지 않는다. 버전을 변경할 때는 설치 도구, 서버의 검증값과 웹 주소를 함께 갱신한다.

## 지형과 지도 자료

| 도구 | 하는 일 |
|---|---|
| `import_bare_earth_dem.py` | FABDEM 타일을 맨땅 지형 패키지로 변환 |
| `condition_dem.py`, `review_conditioned_dem.py` | 도시와 하천 주변의 요철을 고른 지형 생성과 검수([지형 보정](../docs/terrain_conditioning.md)) |
| `import_local_dem.py` | 이용자가 가진 GeoTIFF 높이 자료를 `로컬 DEM`으로 변환. 높이 기준(EGM96 등)을 직접 지정하며 Pillow와 numpy가 필요하다 |
| `import_orthophoto.py` | 정사영상 도엽을 지도 타일 묶음으로 변환 |
| `import_radio_area.py` | 통신 범위 분석에 쓰는 지역의 건물과 지형 준비 |
| `fetch_operations_buildings.py`, `fetch_vehicle_twin_buildings.py` | 저장된 항로와 비행 시험 경로 주변의 건물 높이 받기 |
| [`ground_tiles`](ground_tiles/README.md) | 드론 비행 장소의 지면 타일, 나무와 구조물 제작 |
| `drone_places` | 드론 비행 장소 목록, 임무 점검과 작은 그림 생성 |
| `terrain_build_requirements.txt` | 지형과 지도 도구가 쓰는 Python 패키지 목록 |

## 기체와 모델 자료

| 도구 | 하는 일 |
|---|---|
| `update_vdt.py` | 새 VDT 납품본으로 교체([비행 동역학](../engine/dynamics/README.md)) |
| `import_vdt_kp2.py`, `install_vdt_kfds.py` | KP-2A와 KP-2C의 제원 들이기, KFDS 바인딩 설치 |
| `build_kp2a_fleet_package.py` | 다수 운항용 KP-2A 값을 VDT DB에서 생성 |
| `volocity_package.py` | VoloCity 패키지의 로터 배치와 파생 값 갱신 |
| `import_uam_network.py` | 버티포트와 경유지 표를 프로그램 기록으로 변환([자료 전달 안내](../docs/uam_network_data_handoff.md)) |
| `import_uam_prediction_models.py`, `verify_uam_prediction_models.py` | UAM 경로 예측 모델 들이기와 원본 대조 |
| `evaluate_prediction_model.py` | 받은 예측 모델을 저장된 비행으로 채점 |
| `setup_camera_detection.py` | 카메라 물체 검출 모델 받기와 ONNX 변환 |

## 3D 모델과 화면

| 도구 | 하는 일 |
|---|---|
| [`visual_assets`](visual_assets/readme.md) | 3D 모델 수집, 제작과 검수 |
| `generate_live_visual_assets.py` | 맞는 모델이 없을 때 쓰는 단순 모델 생성 |

## 측정과 확인

| 도구 | 하는 일 |
|---|---|
| [`web_visualization`](web_visualization/readme.md) | 실제 브라우저로 화면 속도와 동작 측정 |
| `simulation_speed_benchmark.py` | 한 대 비행과 다수 운항의 계산 속도 측정 |
| `scenario_fingerprint.py` | 같은 하루가 같은 결과를 내는지 지문으로 대조 |
| `verify_vehicle_twin_dynamics.py` | KP-2 자동 비행 시험 묶음 재현 |
| `verify_operations_diagnostics.py` | 운항 진단 계산의 재현과 속도 확인 |
| `calibrate_uam_schedule.py`, `calibrate_uam_energy.py`, `calibrate_native_uam.py` | 운항표의 단계 시간과 에너지 값을 비행에서 측정 |
| `calibrate_vehicle_twin_braking.py` | KP-2의 감속 거리 측정 |
| `plan_aam_watch.py`, `record_aam_region.py`, `build_aam_watch.py` | 실시간 모니터링이 재생하는 지역별 대표 하루의 편성, 기록, 게시 |

## 개별 연구와 조사

한 연구나 한 문제를 위해 만든 도구다.

| 도구 | 하는 일 |
|---|---|
| `run_front_tiltrotor_*.py`, `evaluate_front_tiltrotor_mission.py`, `validate_front_tiltrotor_package.py`, `verify_front_tiltrotor_replay.py`, `plot_front_tiltrotor_envelope.py`, `evaluate_vehicle_probe.py` | 전방 2로터 틸트 기체의 응답 시험, 임무 비행, 채점과 그림([검증 결과](../docs/validation/20261007_front_tiltrotor.md)) |
| `serve_front_tiltrotor_review.py`, `flight_models/review` | 그 비행 기록을 보는 재생 화면 |
| `start_front_tiltrotor_physical.ps1` | 그 기체로 모사 실기체 서버 실행 |
| `export_front_tiltrotor_module.py`, [`export_front_tiltrotor_module`](export_front_tiltrotor_module/README_KO.md) | 그 기체의 모듈 묶음 내보내기 |
| `probe_conventional1600_manual.py`, `evaluate_conventional1600_manual.py` | 1,600 kg 에어택시의 수동 조종 시험과 채점 |
| `capture_holding_observations.py`, `capture_pilot_failure.py` | 공중 대기와 다수 운항 비행 실패의 상황 저장 |
| `replay_arrival_authority.py` | 저장한 운항표를 따로 돌려 도착 권한 처리 확인 |
