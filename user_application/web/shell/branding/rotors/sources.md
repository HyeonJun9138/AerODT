# 로딩 화면의 기체 애니메이션

각 WebP는 `digital_twin/model_library/visual_assets/aircraft/civilian/<기체 폴더>`의 비행용 GLB에서 렌더링했다.
원본 모델의 출처와 이용 조건은 해당 폴더의 `asset.json`과 `attribution.txt`를 따른다.

- 드론은 수직 이륙과 활주로 이륙 카탈로그에서 모델 파일, 회전축, 회전 방향, 이륙 자세를 읽는다. 구형 쿼드의 날개 방향 보정도 카탈로그를 따른다.
- KP2C는 `drone_kp2_mini/vdt_model.glb`의 목재 프로펠러를 쓴다. `drone_kp2_mini_runway.webp`에서는 앞쪽 두 축이 전방을 향한다.
- KP2A, KP2A-SKID, Joby S4, AMVLab, AirTaxi는 각 모델의 `flight_visual`과 `rotors`를 사용한다. 틸트는 수직 이륙 자세에 맞추고 로터는 기체 모델의 로컬 축을 기준으로 회전한다.

## 다시 만들기

저장소 루트에서 아래 명령을 실행한다. 기존 시각 자산 환경의 Three.js와 Playwright, Edge, 웹 Python 환경, `libwebp_anim`을 지원하는 FFmpeg가 필요하다.
실행 파일 경로는 `PYTHON`과 `FFMPEG` 환경 변수로 지정할 수 있다.

```powershell
node project_support/tools/visual_assets/build_loading_aircraft.mjs
```

파일 이름에서 확장자를 뺀 값을 인수로 주면 해당 보기만 갱신한다. 새 모델을 추가하거나 비행용 GLB 경로가 바뀌면 `../rotor_views.js`의 경로 목록과 로딩 화면 테스트도 갱신한다.

30프레임으로 한 바퀴를 1초에 보여 준다. 회전 방향을 구별할 수 있도록 속도를 낮춘 화면용 표현이다. 로딩 중에는 선택한 보기 하나만 사용하며 비행 제어나 센서 데이터에 연결하지 않는다.
