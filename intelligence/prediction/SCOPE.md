# 예측 경계

학습 모델로 앞일을 읽기 전용으로 계산한다. 구현은 `uam` 폴더에 있다.

| 파일 | 하는 일 |
|---|---|
| `uam_route_model.py` | 검증된 패키지의 순전파. UAM의 단기 10초, 중기 90초, 장기 240초 경로 |
| `uam_features.py` | 그 모델의 입력 좌표와 특징 변환(C++ 계산) |
| `uam_prediction.py` | 같은 기준 시각에서 세 모델의 결과 조립 |
| `risk_prediction.py`, `prism_model.py`, `prism_worker.py` | 주변 교통 위험. 주변 기체의 다음 15초를 여러 갈래와 불확실성으로 예측(PRISM) |
| `flying_object_detection.py` | 기체 카메라 영상에서 비행 물체 검출 |
| `landing_assist` | 착륙대의 관측 격자, 물체 분류와 착륙 안내 |

과거 입력 이력은 Data, 현재 물리 상태는 `engine/runtime`이 소유한다. 예측은
별도의 미래 결과이며 제어기에 되먹임하지 않는다. 실제 FastPhysics + SimpleFlight
비행 기준선의 실행 순서를 바꾸지 않는다. 입력 근사와 수치 검증 한계는
[UAM 경로 예측](../../docs/adr/0058_uam_learned_prediction_comparison.md)과
[주변 교통 위험](../../docs/adr/0078_prism_nearby_risk.md)의 결정 기록에 있다.
