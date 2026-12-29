# AerODT 소리: 조작음, 알림, 환경음, 기체 소리

2026-12-09에 넣었다. 설계는 `2026-12_AerODT_효과음_배경음_제작안.md`(바탕화면), 소리 파일과 합성 코드는 같은 날 만든 `2026-12_AerODT_프로그램_음향`에서 왔다. 같은 날 2차로 설정 한 벌, AI Labs 비행 소리, Library 무대 소리를 넣었다.

## 한눈에

| 층 | 만드는 법 | 코드 | 시작하는 곳 |
|---|---|---|---|
| 조작음, 알림, 전환음 | 합성 (한 음색, D 장조 5음) | `platform/web/shell/sound/`, `visualization/web/sound_cues.js` | `app.js`가 모든 도메인에서 하나 |
| 장소의 소리 (도시, 버티포트, 강, 밤, 새) | 녹음 파일 | `visualization/web/ambience_mix.js`, `ambience_player.js`, `sound/` | 지도와 드론 엔진이 각자 |
| 바람 | 합성 | 각 엔진 | 각 엔진 |
| 기체 | 합성 (회전수, 틸트, 거리를 따른다) | `selected_entity_audio.js`(지도), `drone_sound*.js`(드론, VDT, AI Labs, Library, 비행 시험실) | 각 도메인 |
| 풍동 (송풍기, 덕트, 시험부 공기) | 합성 | `solutions/aam/aircraft_analysis/ui/lab_sound.js` | 비행 시험실 |
| 설정 | 한 벌 (`aerodt.sound.v2`) | `platform/web/shell/sound/sound_settings.js`, `sound_panel.js` | 사이드바 아래 '소리' 줄 |

- 소리 파일은 `visualization/web/sound/`의 Opus 31개(4.17 MB)이고 목록은 `sound_manifest.json`이다. 장면에서 처음 필요할 때 읽는다
- `AudioContext`는 첫 누름에서만 만든다. 조작음용 하나, 지도용 하나가 있고, 드론 스튜디오, AI Labs, Library, 비행 시험실은 열려 있는 동안 각자 하나를 쓰고 나가면 놓는다

## 화면에서 소리 내기

누름 소리는 눌린 요소를 보고 고른다 (`shell/sound/press_cues.js`).

| 요소 | 소리 |
|---|---|
| `.adt-btn--primary`, `.home-card`, `.domain-card`, `.app-sidebar__row` | `ui.tick` |
| `.adt-seg button`, `[role="tab"]` (이미 골라진 것은 무음) | `ui.tab` |
| `.adt-switch`, `[role="switch"]`, 혼자 있는 `aria-pressed` 단추 | 눌린 뒤 상태에 따라 `ui.on`, `ui.off` |
| 나란히 있는 `aria-pressed` 단추들 | 하나가 켜지며 다른 하나가 꺼지면 `ui.tab`, 아니면 `ui.on`, `ui.off` |
| 그 밖의 단추, 아이콘 단추, 링크 | 무음 |

요소에 직접 적을 수도 있다.

| 속성 | 뜻 |
|---|---|
| `data-sound="ui.tick"` | 그 소리 |
| `data-sound="none"` | 그 요소와 안쪽은 무음 |
| `data-sound="ui.step"` | 사다리의 한 단계. 같은 표시를 한 형제 중 몇 번째인지가 음높이다 (`data-sound-step`으로 직접 줄 수도 있다) |
| `data-sound="toggle"` | 눌린 뒤 상태로 켬, 끔 |

누름이 아닌 일(작업이 끝남, 서버 상태가 바뀜, 단축키)은 신호를 보낸다.

```js
import {soundCue} from './shell/sound/cue.js';
soundCue('ntf.done', {elapsedMs});          // 3초 안에 끝난 일은 ui.on으로 바뀐다
soundCue('ui.pick', {variant: 'vertiport', pan});
soundCue('trn.fly', {duration: 1.6, distanceM});
```

- `<dialog>`, `window_workspace.js`의 창, `shell/scene_panels.js`의 패널은 열리고 닫힐 때 스스로 `ui.open`, `ui.close`를 낸다
- 디지털 트윈 쪽 모듈은 화면 코드를 불러오지 않는다. 지도는 `globe.cue()`로 알리고 `app.js`가 `globe.onSoundCue`로 받아 넘긴다

## 이름

| 종류 | 이름 |
|---|---|
| 조작음 | `ui.tick`, `ui.tab`, `ui.on`, `ui.off`, `ui.open`, `ui.close`, `ui.pick`, `ui.place`, `ui.remove`, `ui.step`, `ui.deny`, `ui.shutter` |
| 알림 | `ntf.send`, `ntf.receive`, `ntf.info`, `ntf.caution`, `ntf.warning`, `ntf.error`, `ntf.done`, `ntf.ready`, `ntf.start`, `ntf.end` |
| 전환 | `trn.enter`(`variant: 'long'`은 UAM 지도 입장 비행), `trn.leave`, `trn.fly`, `trn.seat`(`variant: 'out'`) |
| 기체 사건 (엔진이 직접 낸다) | `evt.touchdown`, `evt.liftoff`, `evt.rotor_up`, `evt.rotor_down`, `evt.wheel`, `evt.tire`, `evt.nacelle_lock`, `evt.drone_start`, `evt.drone_impact` |

옛 이름 `click`, `request`, `received`, `error`는 `ui.tick`, `ntf.send`, `ntf.receive`, `ntf.error`로 읽는다.

## 규칙 (`interface_sound.js`)

| 규칙 | 값 |
|---|---|
| 같은 조작음 다시 내기 | 0.09초 |
| 같은 알림 다시 내기 | 4초. 완료음 10초, 요청과 응답 0.25초, 준비, 시작, 마침 1초 |
| 한 동작에 소리 하나 | 어떤 소리든 난 뒤 0.15초 안의 창 열림, 닫힘은 내지 않는다 |
| 지도에서 고른 뒤 | 1.5초 안에 뜨는 카드나 패널은 열림 소리를 내지 않는다 |
| 창이 스스로 움직일 때 | 최근 1.5초 안에 누름이나 키가 없으면 열림, 닫힘은 무음 |
| 연달아 누를 때 | 2초 안에 다섯 번을 넘으면 6 dB 작게. 되풀이마다 음높이 0.15반음, 크기 1 dB 안에서 달라진다 |
| 동시에 | 조작음 2, 알림 2, 전환 1 |
| 움직임 줄이기 | `trn.enter`, `trn.leave`, `trn.fly`는 내지 않는다 |
| 주의, 경고 | `aerodt:sound-duck` 신호를 보내고 지도 소리가 0.8초 동안 3 dB, 6 dB 물러난다 |
| 끄기 | 설정 한 벌의 '소리' 스위치. 어디서 끄든 모든 소리가 꺼진다 |
| 크기 | 설정 한 벌의 '조작음과 알림'에 '전체'를 곱한다 |

## 설정 한 벌 (`shell/sound/sound_settings.js`)

종전에는 지도와 드론 스튜디오가 켬, 끔과 음량을 따로 가졌다. 지금은 한 벌이고 `aerodt.sound.v2`에 저장한다. 소리를 내는 곳은 모두 이 값을 읽고, 어디서 바꾸든 모두 따라간다.

| 항목 | 기본 | 받는 곳 |
|---|---|---|
| 소리 | 켬 | 모든 소리 |
| 전체 | 60% | 모든 소리 |
| 조작음과 알림 | 70% | 조작음, 알림, 전환음 |
| 기체 | 100% | 지도의 고른 기체, 드론, VDT, AI Labs, Library의 기체 |
| 주변 기체 | 65% | 지도의 주변 기체 6대 |
| 환경 | 60% | 바람, 장소의 녹음, 새 |

- 엔진마다 만들어진 기준이 달라서 몫을 곱해 준다. 기본값에서 지도는 종전의 45%, 드론은 종전의 80%와 같은 크기다 (`mapLevels()`, `droneLevels()`, `interfaceGain()`)
- 보이는 곳은 세 군데이고 모두 같은 값이다. 사이드바 아래의 '소리' 줄(모든 도메인, 여섯 항목), 지도 설정 창의 사운드 절(막대 다섯), 드론 스튜디오의 소리 창(스위치와 막대 넷, 주변 기체 없음)
- 옛 값(`aerodt.sound.*.v1`, `aerodt.drone.sound`)은 처음 한 번 옮긴다. 지도에 저장된 값이 있으면 그것을, 없으면 드론의 값을 쓴다. 옛 키는 지우지 않는다
- 새 화면에서 소리를 낼 때는 `soundSettingsOf(document)`로 받아 `watch()`로 따라간다. 음량 막대를 따로 만들지 않는다

## 장소의 소리 (`ambience_mix.js`)

듣는 자리의 지면 위 높이와 가장 가까운 데크까지의 거리로 층의 비율을 정한다. 값은 계단 없이 이어진다.

| 지면 위 높이 | 가까운 도시 | 먼 도시 | 새, 벌레 | 바람 |
|---|---|---|---|---|
| 0~40 m | 100% | 40% | 100% | 30% |
| 150 m | 0% | 100% | 0% | 50% |
| 600 m | 0% | 40% | 0% | 80% |
| 2 km 이상 | 0% | 0% | 0% | 0% |

| 데크까지 거리 | 버티포트 |
|---|---|
| 900 m | 0% |
| 520 m (버티포트를 눌렀을 때 카메라가 서는 곳) | 35% |
| 250 m | 70% |
| 120 m 안 | 100% |

- 새는 화면의 하늘 설정을 따른다. 아침 분당 9회, 한낮 5.4회, 오후 6.3회, 해질녘 4회, 밤 0회. 흐리면 70%, 바람이 세면 준다. 60 m 안에서 로터가 돌면 8초 동안 조용하다
- 밤 벌레는 해질녘 50%, 밤 100%. 강 위 60 m 아래에서는 물소리가 들리고 도시가 조금 물러난다
- 3 km 안에 떠 있는 기체가 여섯 대를 넘으면 먼 로터 소리 한 겹(`AMB_sky_many`)이 150 m 위에서 들린다
- 조종석과 객실에서는 바깥 층이 모두 빠지고 `AMB_cabin`만 남는다
- 지도 표본은 `domains/uam/audio/entity_sound_controls.js`의 `placeFacts()`가 0.25초마다 만든다

## 지도의 기체 소리 (`selected_entity_audio.js`)

| 항목 | 내용 |
|---|---|
| 프로펠러 음 | 비행실과 같은 모델과 같은 엔진(`drone_sound_model.js`, `drone_sound_engine.js`)을 기종별로 쓴다. 기종의 값은 `aircraft_voice.js`의 표 하나, 기준은 KP-2A |
| 주변 기체 | 음 하나짜리 가벼운 소리. 음높이와 크기는 같은 모델에서 구한다 |
| 고역 | 고른 기체는 22,000/(1+거리/45) Hz, 900 Hz~8 kHz. 주변 기체는 종전 값 |
| 도플러 | 거리 변화로 음높이를 바꾼다. 8% 안. 카메라가 한 번에 뛴 것은 속도로 보지 않는다 |
| 순항 | 비행실의 모델이 정한다. KP-2A는 뒤 로터가 멈추고 앞 로터만 남는다 |
| 시동과 정지 | 착륙한 기체의 로터는 화면과 소리 모두 6초에 걸쳐 멈춘다(`rotor_run_down.js`) |
| 착지와 떠오름 | 300 m 안의 기체. 거리만큼 작고 어둡고 늦게. 같은 기체는 4초 안에 다시 내지 않는다 |
| 실내 | 조종석 650 Hz, 객실 480 Hz 위를 덜고 객실은 3 dB 작다 |
| 배속 | 4배속 절반, 8배속 이상은 고른 기체만 약 3분의 1, 일시 정지는 0.3초에 무음. 장소의 소리는 그대로 흐른다 |
| 걸음 | 데크 걷기에서 0.7 m에 한 번, 달리면 1.1 m에 한 번 |
| 문 | 화면의 문이 열리기 시작할 때와 닫히기 시작할 때. 지도, 계획 비행, 비행실 모두 같다(`door_motion.js`) |
| 배터리 부족 | 조종석에 앉은 기체의 잔량이 20 % 아래로 내려갈 때 한 번. 35 %까지 충전하면 다시 알린다 |
| 한계 | 압축기 뒤에 부드러운 천장 |

비행실에서는 다른 조종사의 기체도 들린다. 1,500 m 안의 가까운 셋까지이고, 소리의 크기는 거리로 정한다(`neighbour_sounds.js`).

드론과 VDT 엔진은 종전의 합성 새와 벌레 대신 같은 녹음을 쓴다. 드론 시험장은 `AMB_field`, VDT의 데크는 `AMB_vertiport`다.

## AI Labs의 비행 소리 (`domains/drone/reality_view/flight_sound.js`)

| 장면 | 기체 | 장소의 녹음 |
|---|---|---|
| 광나루 들판 | 드론 엔진 그대로 | `AMB_field`, 먼 도시 |
| 캠퍼스 코스 | 드론 엔진 그대로 | `AMB_campus`, 먼 도시 |
| 시가지 왕복, 수동 비행 | 드론 엔진 그대로 | `AMB_city_near`, 먼 도시 |

- 듣는 자리는 장면을 그리는 카메라다 (`cameraEar()`). 화면 어디든 처음 누를 때 소리가 시작된다
- 여객기 장면의 제트 소리와 `AMB_airport` 녹음은 2026-12-11에 민항기 리얼리티 뷰를 없애면서 뺐다. 빼기 전 코드와 녹음은 `data/workspace/archive/airliner_reality_view_20261211`에 있다

## Library의 무대 소리 (`library/model_gallery/stage_sound.js`)

- 로터를 돌리면 그 기체의 제자리 비행 소리가 난다. '로터 회전' 단추의 60%가 제자리 비행이고 막대를 올리면 높고 커진다
- 기체의 크기와 로터 수, 기록에 있는 최고 회전수로 음을 정한다. 작은 쿼드는 129 Hz. 기록에 최고 회전수가 있는 KP-2A는 실제 호버 회전수(최고 1,120 rpm의 85.5%인 958 rpm)로 들려 비행 화면과 같은 80 Hz다(2026-12-16까지는 단추의 60%인 672 rpm, 56 Hz였다)
- 기록에 회전수가 없는 큰 기체(Joby S4, AMVLab, 에어택시, VoloCity, NASA 개념기)는 KP-2A와 같은 종류의 프로펠러로 보아 70~100 Hz로 들린다(아래 "KP-2A처럼 프롭 음으로")
- 전시장이므로 어느 기체든 같은 크기(약 -26 dBFS)로 들리고 카메라를 돌려도 변하지 않는다. 좌석 시점에서는 650 Hz 위를 덜고 절반으로 줄인다
- '착지' 단추는 누를 때가 아니라 바퀴가 바닥에 닿는 순간에 소리가 난다 (누른 뒤 약 1.7초). 바퀴가 있으면 스트럿 소리가 뒤따른다
- 엔진은 들을 수 있는 모델이 처음 무대에 오를 때 받아 온다. 건물이나 사람만 볼 때는 받지 않는다

## 드론 시뮬레이터의 큰 기체 소리 (`drone_sound_model.js`, 2026-12-16)

- AAM 조종 연습 기체(에어택시, KP-2A, Joby S4, AMVLab, VoloCity)는 소형 드론 식으로 소리를 만들고 있었다. 그 식을 900 kg 기체에 쓰면 지름 37 cm 로터가 1초에 474바퀴 도는 것으로 계산돼 날 통과음이 950 Hz가 되고, 크기에 상한이 없어 출력 한계에 눌렸다
- 지금은 로터 지름이 1 m 이상이면 큰 로터로 낸다. 크기는 VDT 기체와 같은 상한을 쓰고, 들리는 날 통과음이 1초에 70번보다 느리면 100 Hz 아래를 덜어 낸다(아래 규칙이 생긴 뒤로는 그렇게 느리게 들리는 큰 기체가 없다)
- 목록에 로터 값(`rotor_blades`, `rotor_diameter_m`, `hover_rpm`)이 있으면 보고된 회전수 그대로 낸다. VoloCity(지름 2.3 m, 872 rpm, 날 2개, 날 통과 29 Hz, 들리는 음은 그 세 배인 87 Hz)와 KP-2A(VDT와 같은 값)가 그렇다. 값이 없는 기체는 무게에서 구한다. 사람이 타는 무게(600 kg 이상)면 KP-2A와 같은 종류의 프로펠러로 보고, 그보다 가벼우면 원판 하중을 450 N/m²에서 멈춘다. 로터가 8개를 넘으면 원판 하중 180에 날 2개로 본다
- VoloCity는 원판 하중이 118 N/m²로 낮아 음색을 부드럽게(`softness`), 크기를 2.5 dB 작게 낸다. 로터 18개가 조금씩 어긋나 따로 울리고(엔진의 음 수 8에서 18로), 날이 지나가는 박동은 로터 수만큼 흐려진다(`beat`)
- 날개가 없는 기체는 순항에서도 기체 바람 소리를 따로 내지 않는다. 기체 카메라가 조종석 눈 위치인 VoloCity는 그 시점에서 객실 안 소리로 들린다(목록의 `onboard_view`)
- 드론, 활주로 기체, VDT의 KP-2A와 KP-2C는 그대로다. 같은 장면 20개를 고치기 전 코드와 나란히 렌더링해 16비트 한 칸 안에서 같음을 확인했다
- 재는 법: `tools/web_visualization/drone_sound_check.mjs`에 비행 기록(`name=flight.json,models.json,view,from,to,ambient,family`)을 주면 같은 엔진으로 화면 밖에서 렌더링한다. 2026-12-16 측정, 도구, 들어 보는 파일은 `data/workspace/logs/runs/20261216-volocity-sound`에 있다

| VoloCity 호버, 추적 시점 | 고치기 전 | 고친 뒤 | 견줄 값: VDT의 KP-2A |
|---|---|---|---|
| 가장 센 음 | 945 Hz | 87 Hz | 80 Hz |
| 에너지 중심 | 1,465 Hz | 262 Hz | 310 Hz |
| 1 kHz 위 에너지 | 29% | 2% | 4% |
| 크기 | -8.4 dBFS, 출력 한계에 눌림 | -16.7 dBFS | -13.3 dBFS |

### KP-2A처럼 프롭 음으로 (2026-12-16 밤)

사용자 평가: KP-2A의 기존 소리가 좋다(프롭 소리만 나는 느낌). VoloCity와 Joby는 엔진 같은 소리가 심하다. KP-2A와 비슷하게.

- 차이는 날 통과 박자였다. KP-2A는 1초에 80번(프로펠러 음), Joby는 60번으로 잡혀 있었고 VoloCity는 29번이다. 1초에 50번쯤 아래의 날 통과는 음이 아니라 박동으로 들리고, 배음이 붙은 박동은 엔진 소리다
- 로터 값이 없는 사람이 타는 기체(Joby S4, 에어택시, AMVLab)는 KP-2A와 같은 종류의 프로펠러로 본다(`CREWED_DISC_LOADING` 1,100 N/m², `CREWED_TIP_SPEED_MPS` 115 m/s). 날 5개가 1초에 86번 지나간다
- 날 통과가 느린 큰 로터는 그 날 통과의 정수배 가운데 KP-2A의 80 Hz에 가장 가까운 음으로 들린다(`note`, `PROPELLER_NOTE_HZ`). VoloCity는 세 배인 87 Hz. 회전수를 따라 오르내리는 것은 그대로다. 파형도 그 음의 프로펠러 것으로 쓴다
- 추정한 로터는 들리는 음이 70~100 Hz를 벗어나지 않는다(`NOTE_BAND`). Library 무대는 모델 길이로 무게를 어림하므로 이 범위가 없으면 61~127 Hz로 흩어졌다
- KP-2A(VDT, 조종 연습), 소형 드론, 활주로 기체는 그대로다(기존 장면 19개와 KP-2A 3개 장면이 16비트 한 칸 안에서 같음)
- 같은 날 저녁에 넣었던 전기 추진 소리(모터 음과 끊김 없는 공기 소리)는 사용자가 들어 보고 이전 소리가 낫다고 해서 되돌렸다. 그때의 측정과 코드 사본은 `data/workspace/logs/runs/20261216-electric-sound`에 있다
- 측정, 도구, 들어 보는 파일은 `data/workspace/logs/runs/20261216-propeller-note`에 있다

| 호버, 추적 시점 | 견줄 값: KP-2A | VoloCity 전 | VoloCity 뒤 | Joby S4 전 | Joby S4 뒤 |
|---|---|---|---|---|---|
| 들리는 날 통과음 | 80 Hz | 29 Hz | 87 Hz | 60 Hz | 86 Hz |
| 500 Hz 아래 소리의 8~45 Hz 떨림(엔진 박동) | 2.3% | 20.1% | 1.9% | 3.2% | 2.3% |
| 500 Hz 아래 소리의 45~150 Hz 거칠기 | 21~29% | 35% | 30% | 38% | 32% |
| 에너지 중심 | 303~341 Hz | 237 Hz | 203 Hz | 245 Hz | 319 Hz |
| 크기 (RMS) | -13.4 dBFS | -16.7 dBFS | -15.8 dBFS | -13.5 dBFS | -13.4 dBFS |

## 비행 시험실의 풍동과 시험 소리 (`domains/flight_lab/lab_sound.js`, 2026-12-20)

사용자 요청: 풍동쪽, 비행시험쪽, 기계음 및 바람 소리 자연스럽게.

- 3D 화면이 움직이는 대로 들린다. `tunnel.js`가 그 프레임에 그린 것(상대풍, 후류, 틸트, 회전 여부, 시험 프레임)을 `stage.heard`에 남기고 `studio.js`의 `tick`이 그것을 소리로 낸다. 화면 코드에 더한 것은 이 연결 몇 줄뿐이다
- 공력 시험: 양쪽 송풍기(날 12개)의 낮은 음, 구동부의 가는 소리, 덕트의 낮은 울림, 시험부를 지나는 공기 소리. 송풍기는 무거운 기계처럼 몇 초에 걸쳐 올라가고(큰 풍동일수록 느리게) 더 천천히 내려간다. 순항 속도에서 송풍기 음은 어느 크기의 풍동이든 약 90 Hz다. 카메라가 가까운 쪽 송풍기가 더 크고 그쪽에서 들린다
- 송풍 + 추력, 추력 시험: 해석이 돌리는 로터만 그 출력의 회전수로 돈다(출력의 세제곱근). 소리는 드론 시뮬레이터와 VDT의 로터 소리 그대로이고, 사람이 타는 설계는 날 5개로 낸다(Library와 같다). KP-2A 호버는 날 통과 약 73 Hz. 큰 로터는 크기에 맞는 빠르기로 올라간다. 바람 없는 방에서는 로터 후류가 덕트 울림과 공기 소리를 조금 일으킨다
- 틸트: 나셀이 움직이는 동안 구동 소리가 난다. 시험을 바꿔 각도가 한 번에 바뀌는 것은 움직임으로 치지 않는다
- 시험: 6자유도 비행 기록의 로터 회전수 그대로, 고장 난 모터는 무음. 송풍기는 기체가 받는 바람을 따른다. 재생은 그림을 곧바로 따라가고 멈추면 3초쯤에 걸쳐 잦아든다
- 홀의 잔향은 풍동 크기를 따른다(벤치 풍동 0.55초, 실물 크기 2초 남짓). 듣는 자리는 시험부 창보다 가깝지 않다(2.5 m). 그래서 작은 드론도 큰 기체와 비슷한 크기로 들린다
- 크기: 풍동은 설정의 '환경', 로터는 '기체'를 따른다. 호버 약 -18 dBFS(KP-2A, 소형 드론 모두), 최대 출력은 그보다 1~4 dB 크게, 순항 속도의 풍동 약 -19, 시험 재생 약 -18.5. 버스의 완만한 압축기가 최대 출력을 눌러 주고, 그 압축기가 더하는 보정 이득은 다시 덜어 낸다(`GLUE_TRIM`)
- 엔진에 `destination` 선택이 생겼다(`drone_sound_engine.js`). 주지 않으면 전처럼 장치로 바로 나간다
- 숫자와 도구: `data/workspace/logs/runs/20261220-flight-lab-sound`(화면 밖 렌더링 `tools/render.mjs`, 실제 화면 확인 `tools/check.py`와 `check_leave.py`, 확인 서버 `tools/isolated.py`, 들어 보는 파일 `비행시험실_소리_들어보기.wav`)

| 장면 (화면 밖 렌더링, 카메라 기본 위치) | 크기 (RMS) |
|---|---|
| KP-2A 공력 시험, 59 m/s | -19 dBFS (덕트 -23, 송풍기 -22, 공기 -24, 구동부 -37) |
| KP-2A 추력 시험 호버 / 최대 출력 | -17.5 / -16.5 dBFS |
| 소형 드론(노리) 추력 시험 호버 / 최대 출력 | -18 / -14.5 dBFS |
| KP-2A 송풍 + 추력 | -17.5 dBFS |
| KP-2A 전체 임무 재생 | -18.5 dBFS |
| 벤치 풍동(노리) 13 m/s | -25 dBFS |

## 손볼 때

- 음높이, 길이, 크기는 `sound_cues.js`의 표에 있다
- 큰 기체가 KP-2A와 얼마나 비슷하게 들리는지는 `drone_sound_model.js`의 `PROPELLER_NOTE_HZ`(기준 음), `NOTE_BAND`(추정 로터의 범위), `CREWED_DISC_LOADING`과 `CREWED_TIP_SPEED_MPS`(로터 값이 없는 기체의 프로펠러)로 정한다
- 큰 기체의 음색은 `drone_sound_model.js` 위쪽의 상수(원판 하중 상한, 부드러움의 범위)와 `drone_sound_engine.js`의 `rotorWave`(느린 날 통과음에서 덜어 내는 대역)에 있다
- 높이 띠와 버티포트 거리는 `ambience_mix.js` 위쪽의 점 목록이다
- 비행 시험실의 크기와 빠르기는 `lab_sound.js` 위쪽의 상수다(`TUNNEL_OUTPUT`, 네 소리의 크기, `ROTOR_GAIN`, `EAR_NEAR_M`, `SPOOL_UP_S`, `WET`)
- 녹음을 바꾸려면 `sound/`의 파일을 같은 이름으로 바꾸고 `sound_manifest.json`의 길이를 맞춘다
- 시험: `interface_sound.test.mjs`, `scene_ambience.test.mjs`, `entity_sound.test.mjs`, `ground_and_transition_sound.test.mjs`, `drone_sound*.test.mjs`, `manual_sound_cues.test.mjs`, `sound_settings.test.mjs`, `ai_labs_flight_sound.test.mjs`, `library_stage_sound.test.mjs`, `flight_lab_sound.test.mjs`, `aircraft_voice.test.mjs`, `test_aircraft_voice_facts.py`
- 두 화면의 음높이와 크기 견주기: `tools/web_visualization/map_voice_check.mjs`
- 실제 지도에서 값 보기: 주소에 `?diagnostics=1`을 붙이면 `aerodtDiagnostics.globe`로 `placeFacts()`를 불러 볼 수 있다

## 아직 넣지 않은 것

- 데크 가까이의 지면 반사와 하강풍, 로터 수만큼의 음
- 탑승 계단, 충전 연결, 탑승객 걸음 (파일은 있다)
- 지도 바람을 실황 바람 값에서 가져오기 (`globe.soundWindMps`를 채우면 쓴다. 지금은 초속 2 m)
- Library의 틸트 구동 소리, 로터가 없는 기체(제트기 등)의 소리
