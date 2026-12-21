# 조비 S4, AMVLab, 에어택시의 실제 크기와 실물 크기 탑승객

2026-12-14, 채택

## 배경

사용자 지시(2026-12-14): "전체적으로 좀 맞춰주고, 인승도 너가 보고 적절히 최적화해주고(기존 인승이 파괴될 수 있다는 뜻)".
점검(`data/workspace/logs/runs/20261214-aircraft-size-audit/README.md`)에서 세 기체는 2026-09-17 의 좌석 등급 대표 크기(`aircraft_render_scale.md`)로 그려지고 있었다.

- 조비 S4: 전체 폭 10.8 m(날개 8.24 m, 동체 4.96 m)로 실제(날개 10.7 m, 동체 6.4 m)의 70 ~ 77 %. 객실은 조종사와 승객 2, 사람 0.561 배.
- AMVLab: 15.8 m 는 그대로 두되 객실이 승객 8 에 사람 0.649 배.
- 에어택시: 기록의 `measured_extent_m` 8.123 은 9월 리그(`flight_model.glb`)의 값이고, 화면이 그리는 객실 모델은 7.352 라서 12.0 m 가 아니라 10.86 m 로 그려졌다. 사람은 1.0 배, 승객 4.

## 결정

1. **크기.**
   - 조비: `display_extent_m` 13.9, `measured_extent_m` 7.324883(게시 모델의 정점을 잰 값). 배율 1.469 에서 1.8976 으로. 동체 6.44 m, 날개(끝 힌지 축 포함) 10.64 m, 로터 제외 기체 6.44 x 10.64 m, 전체 길이 7.67 m, 높이 3.72 m. 절차 모델의 미터 기준 `joby_airframe_geometry.M` 도 같은 배율로(UV 가 미터 단위로 남는다).
   - 에어택시: `measured_extent_m` 7.351877(객실 모델을 잰 값), `display_extent_m` 10.86064. 배율 1.4772606 는 그대로라 그려지는 모습은 바뀌지 않는다.
   - AMVLab: 15.8 m, 배율 2.149111 그대로.
2. **인승.** 사람은 모두 1.0 배(키 1.65 ~ 1.85 m)이고 줄여 넣지 않는다.
   - 조비: 조종사 1 + 승객 4(앞을 보는 2열 2석, 조비 공개 좌석 배치). 열 간격 0.80 m.
   - AMVLab: 조종사 1 + 승객 6(앞을 보는 3열 2석). 열 간격 0.81 m. 승객 7, 8 의 자리는 뺐다.
   - 에어택시: 조종사 1 + 승객 2. 클럽 객실의 뒷줄(앞을 보는 열)을 빼고 앞줄(뒤를 보는 열)을 남겼다.
   - `flight_visual.seats` 와 `cockpit.passenger_seats` 를 4, 6, 2 로. 무게(2,400, 3,200, 1,600 kg)와 동역학은 그대로다.
3. **좌석.** KP-2A 가 13.2 m 로 그려지던 때의 KP-2A 성형 좌석 크기(좌석 단위 0.575 m, 방석 0.36 m)를 미터로 정한다. 각 객실에 이미 있는 좌석 메시(`Realistic_contoured_seat`)를 그 크기로 키우고, 두 자리가 나란한 줄은 폭만 0.85 배로 줄인다(0.55 m). KP-2A 도구는 형제 작업이 바꾸고 있어 그 상수와 함수에 기대지 않는다.
4. **객실 다시 맞추기는 새 도구 하나**(`project_support/tools/visual_assets/refit_uam_cabins.py`, 계획은 `PLANS`).
   - 좌석과 탑승객 노드를 계획 위치에 놓고(조비는 03, 04 를 새로 만든다), 탑승객은 `cabin_people.seat_people` 로 실물 크기에 앉힌다(누가 앉는지는 `cabin_people.CAST_ABOARD`).
   - 바닥은 그 높이에서 외피를 따라 다시 그린다. AMVLab 은 두 자리가 나란히 들어가는 폭까지 바닥을 0.11 m 올렸다(파일 0.30 → 0.35).
   - 객실 키트(묶인 가구, 문턱, 내장재)는 좌석과 사람에서 1.5 cm 안에 드는 것만 손댄다. 천장에 매달린 것(머리받이 천장, 수납함, 조명)은 모든 머리 위로 올리고, 외피 안에 들지 않으면 뺀다. 내장재는 삼각형 단위로 뺀다.
   - 조종석 모듈(11/23 에 옮겨 심은 KP-2A 조종석)은 실물 조종사의 눈에서 다시 놓는다. 눈은 앉힌 조종사 모형의 머리에서 잰다. 크기는 모듈의 설계 눈 높이와 조종사 눈 높이의 비이고, 외피가 감싸지 못하면 조종사 바닥을 중심으로 줄인다(`build_realistic_cabins.fit_cockpit` 과 같은 규칙). 화면과 조종간 기록이 같이 움직인다.
   - 승객 시점은 앉은 사람의 머리에서 잰다(에어택시 포함).
   - 조비의 외피 판정은 `joby_airframe_geometry` 의 해석 외피로 한다(객실 리그에는 아직 구입 외피가 있고, 게시 때 새 외피가 그려진다). 다른 둘은 모델의 외피와 유리를 광선으로 잰다.
   - 입력 모델과 그 기록은 해시로 `project_support/cockpit_work/fleet_cabins_20261214/originals/` 에 두고 `flight_visual.cabin_refit` 이 이름을 가진다. `--rebuild` 는 거기서 다시 만들고, 라이브러리 파일과 바이트 단위로 같다.
5. **조비 동체.** 실제 크기에서 둘째 줄 좌석 아래로 구입 동체의 배가 올라와 있었다. `_FUS` 의 아랫선을 x -0.05 ~ -0.75 에서 최대 0.071(파일 단위, 0.13 m) 낮추고 그 뒤로 꼬리까지 이어지게 했다. 윗선, 폭, 날개, 꼬리는 그대로다.
6. **함께 다시 낸 기록.** 문 위치(조비는 새 배율로: 앞 0.133 m, 옆 0.860 m, 높이 0.721 m), 지상 윤곽(`aircraft_ground_footprint.py`), 조종석 화면과 조종간, 승객 시점, `size_basis`("N인승 운항용 대표 크기" 대신 "N인승(조종사 1 + 승객 N) 운항 크기"), Library 색인.

## 다시 만들기

```
project_support/environment/python_venv/Scripts/python.exe project_support/tools/visual_assets/refit_uam_cabins.py --rebuild
cd project_support/tools/visual_assets
../../environment/web_venv/Scripts/python.exe publish_joby_airframe.py
../../environment/web_venv/Scripts/python.exe -c "import aircraft_ground_footprint as g; [g.write(a) for a in ('projectairsim_airtaxi','amvlab_evtol')]"
../../environment/web_venv/Scripts/python.exe build_gallery_index.py
```

객실 도구는 open3d 가 있는 `python_venv`, 조비 외형 게시는 `web_venv` 로 한다(PNG 바이트가 달라지면 조비 재현 시험이 떨어진다).

## 검증

- 잰 값(게시 파일): 조비 13.90 x 7.67 x 3.72 m, AMVLab 15.80 x 11.42 x 4.37 m, 에어택시 10.86 x 9.20 x 4.26 m. 모든 탑승객 1.0 배, 앉은 머리 꼭대기가 바닥 위 1.19 ~ 1.41 m(에어택시는 방석이 0.44 m 로 높다).
- 좌석과 사람이 외피에서 떨어진 최소 거리: 좌석은 조비 0.008 m(둘째 줄), AMVLab 0.018 m(셋째 줄), 사람은 조비 0.0096 m(조종사 머리), AMVLab 0.075 m. 조비 외형 게시에서 안으로 당겨진 꼭짓점은 조종석 모듈 22 개뿐(전에는 42 개).
- 새 시험 `test_fleet_true_sizes.py`(21 개, open3d 환경. web_venv 에서는 외피와 재현 시험 4 개가 건너뛴다). 고친 시험: `test_airtaxi_cabin_people.py`, `test_amvlab_exterior.py`, `test_uam_cabin_assets.py`(좌석 수), `test_cabin_passengers.py`(조비 4, 에어택시 2), `web_live/test_visual_assets.py`(그리는 모델을 정점으로 재고, 좌석 수에 따른 크기 순서는 뺐다).
- 화면(확인용 서버 18882, 헤드리스 Edge): Library 에서 세 기체의 크기 표시와 승객석 시점, 드론 시뮬레이터 AAM 조종 연습의 조비 S4, 운항 지도(여의도, 잠실 이틀 운항)의 에어택시와 AMVLab 주기. 기록 `data/workspace/logs/runs/20261214-fleet-cabins/after/`.

## 남긴 것

- **조비 조종석.** 실물 조종사 눈 높이에 맞는 KP-2A 모듈(배율 1.057)은 조비 기수에 들어가지 않아 0.712 로 줄었다. 화면 중심이 눈에서 수평 아래 47°다(AMVLab 34°, KP-2A 새 배치 32°). 조비 전용의 작은 계기판이 필요하다.
- **버티포트.** 로터까지 감싸는 최소 원의 지름(D)은 조비 13.91 m, 에어택시 12.38 m, AMVLab 16.83 m 다. 기본 설계 D 12 m 를 셋 다 넘는다. 주기장 원(지름 14.4 m)에 조비는 양쪽 0.24 m 남기고 들어가고 AMVLab 은 2.43 m 넘친다(전부터).
- **비행 모델의 로터 위치**(`joby_tiltrotor_config.hpp`)는 1.469 배 때 화면 힌지에서 잰 값이라 새 그림보다 1/1.29 작다. 동역학은 고치지 않았다(조정 세션). 같은 날 실제 크기 그림의 힌지로 맞췄다(`20261214_joby_rotor_stations.md`).
- **X-57.** 외형은 이미 실제 크기(날개 9.64 m, 길이 8.51 m, 끝 모터 포함 10.99 m)다. 객실 키트가 승객 4 석, 방석 0.26 m 의 3분의 1 크기이고 사람이 0.339 배다. 실제 2인승으로 객실을 다시 깔아야 한다.
- 9월 체인(`build_uam_cabins.LAYOUTS`, `build_premium_cabins.py`, `build_detailed_cabins.py`)은 옛 배치를 그대로 기록한다. 그 체인을 다시 돌리면 이 결정 전의 객실이 나온다. 그 뒤에 이 도구를 다시 돌린다.
