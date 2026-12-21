# UAM 착륙 카메라 오프라인 형식 v1

2026-11-25. 세션 2의 자료 생성기와 세션 5의 독립 채점기가 같은 노출·픽셀·좌표계를 사용하도록 파일 형식을 고정한다. 기체 고정 센서의 보정은 기체 패키지 또는 녹화 보정 파일에서 가져온다. 예제의 보정 출처는 손계산용 fixture다. [세션 1 인계 기록](../plans/uam_camera_landing_training/session_01_contracts.md) · [불변 자료형](../../../digital_twin/contracts/landing_camera.py)

## 파일과 접근 권한

```text
dataset/
  dataset.json
  splits.json
  inputs/calibration.json
  inputs/frames.jsonl
  inputs/rgb/*.png
  targets/{train,validation,test}/frames.jsonl
  targets/{train,validation,test}/instances.json
  targets/{train,validation,test}/events.jsonl
  targets/{train,validation,test}/maps/*.npy
predictions/
  semantic.jsonl
  geometry.jsonl
  maps/*.npy
```

JSON과 JSONL은 UTF-8이다. 각 문서, JSONL의 각 행에 정수 `schema_version: 1`을 적는다. 중첩 객체는 부모의 버전을 따른다. 필드 추가와 뜻 변경은 새 형식 버전을 부여한다. 모르는 필드나 지원하지 않는 버전은 오류다. 자산 참조는 `{"path":"rgb/…png","sha256":"…"}` 형태다. 경로는 해당 색인 파일이 있는 폴더 기준의 상대 POSIX 경로다. 색 영상은 `rgb/`, 배열은 `maps/` 안에서만 읽는다. SHA-256은 저장한 파일 **바이트**의 소문자 64자리 16진수다. RGB는 단일 RGB8 PNG이고 배열은 pickle 없는 NPY이다. 다음 예제는 작업 폴더를 인자로 받는다.

```python
from pathlib import Path
from user_application.landing_assist.camera_inputs import open_inputs
from user_application.landing_assist.camera_targets import open_training_targets, open_scoring_targets, read_dataset
from user_application.landing_assist.camera_predictions import read_predictions

run = Path(input("Session 1 run directory: "))
bundle = run / "dataset"
inputs = open_inputs(bundle / "inputs")
key = next(iter(inputs.frames))
frame = inputs.read(key)                     # RGB, 노출, 식별자, 보정, 관측 품질
other_key = inputs.mate(key)                 # 단안이면 None
info = read_dataset(bundle)                  # 분할과 출처는 조립·채점에서 사용
train = open_training_targets(bundle, "train", inputs)
visible = train.read(key)                    # 예제의 첫 키는 train
predicted = list(read_predictions(run / "predictions", "geometry", inputs))
test = open_scoring_targets(bundle, "test", inputs)  # 예측을 저장한 뒤 독립 채점에서 연다
```

`open_inputs`는 보정·프레임 색인을 검사하고, `read(key)`는 그 노출의 PNG 체크섬과 실제 크기를 검증한 뒤 디코딩한다. 반환하는 `CameraInput`에는 출처 파일명, 분할, 시나리오명, 정답 자세·깊이, 배우 위치, 사건이 들어가지 않는다. 에피소드 ID는 시나리오 조건을 암호화하지 않은 불투명한 식별자로 발급한다. 입력 폴더만 복사해도 추론할 수 있다. 감독 학습 로더는 train·validation만 연다. 자료 제작자가 세 분할 전체를 점검하는 명령은 `verify_dataset(bundle)`이다. [영상 로더](../../../user_application/landing_assist/camera_inputs.py) · [정답과 무결성 검사](../../../user_application/landing_assist/camera_targets.py)

## 자료·노출·보정

| 파일 | v1 내용 |
| --- | --- |
| `dataset.json` | `dataset_id, dataset_version, label_version, content_sha256, episodes, calibration_sources`. 에피소드마다 `episode_id, group_id, source, source_ref, annotation_source`를 적는다. `source`는 `fixture, synthetic, recorded` 중 하나다. `calibration_sources`는 보정 ID에서 기체 패키지·녹화 보정·fixture 출처로 가는 표다. |
| `splits.json` | `groups`의 `train, validation, test`에 원본 접근 그룹 ID 목록을 적는다. 각 그룹은 정확히 한 분할에 속한다. 좌우·같은 접근의 절편·증강본은 같은 그룹을 사용한다. |
| `inputs/frames.jsonl` | 키 `(episode_id, camera_id, frame_id)`, `capture_ns, clock_kind, width_px, height_px, pixel_order, quality, calibration_id, stereo, rgb`. `frame_id`는 0 이상의 정수다. `capture_ns`는 에피소드 시계의 노출 시각(0 이상의 정수 ns)이다. 한 에피소드의 `clock_kind`는 `simulation, monotonic, utc` 중 하나로 고정하며 카메라별 행 순서에서 시각은 엄격히 증가한다. UTC는 Unix epoch, 나머지는 해당 에피소드 시계의 원점을 쓴다. |
| `inputs/calibration.json` | `cameras` 목록에 버전이 붙은 `calibration_id`, 장착 `camera_id`, 원본 크기, `fx_px, fy_px, cx_px, cy_px, lens_model, distortion, T_body_from_camera`를 적는다. 보정값이나 래스터가 바뀌면 새 ID를 발급한다. `stereo_rigs` 목록은 `rig_id, left_calibration_id, right_calibration_id, max_skew_ns`를 고정한다. |

`pixel_order`는 `RGB`, 배열 인덱스는 `[v,u,channel]`, `uint8` 범위는 0~255다. `quality`는 `nominal, degraded, placeholder` 중 하나로 실제 입력 상태만 표현한다. 정상 단안은 `stereo: null`이며, 보정 없는 2D 녹화는 `calibration_id: null`을 허용한다. 스테레오 노출의 `stereo`에는 `rig_id, pair_id, mate_camera_id, mate_frame_id`가 있다. 두 키는 같은 에피소드에서 서로를 가리키고 해당 rig의 좌우 보정을 하나씩 사용한다. `pair_id`는 에피소드마다 한 쌍에만 사용한다. 두 노출 간 차이의 절댓값은 `max_skew_ns` 이하여야 한다. 이 한계를 넘긴 쌍은 `stereo_skew`, 짝이 없거나 잘못 연결된 선언은 `stereo_pair`로 식별한다. 단안으로 저장한 한 장은 계속 의미 인식에 쓸 수 있다.

**좌표와 깊이.** 카메라 광학축은 x 오른쪽, y 아래, z 전방이다. 기체축은 x 앞, y 왼쪽, z 위다. 위치와 깊이의 단위는 m다. 행 우선 4×4 강체 행렬에 열벡터를 곱해 `p_body = T_body_from_camera @ [x_cam, y_cam, z_cam, 1]`을 얻는다. 투영은 역변환으로 카메라 좌표를 구한 뒤 `(x/z, y/z)`에 왜곡과 내부 보정을 적용한다. `pinhole`은 왜곡 목록이 비어 있고, `brown_conrady`는 정규화 좌표에서 방사·접선 계수 `[k1,k2,p1,p2,k3]`를 적용한다. `z_m`는 **각 참조 카메라 자신의 광축 z**다.

기존 네이티브 `CameraStateSample`의 sequence·시각·영상 크기·초점거리·주점은 녹화 어댑터가 대응시킬 수 있다. 이 샘플의 위치와 자세는 NED에 표현한 현재 카메라 상태다. 기체 장착 변환은 고정 보정에서 가져오고, 데크 좌표의 거리점과 native의 현재 자세는 RGB 추론 입력에서 제외한다. [네이티브 카메라 메타데이터](../../../digital_twin/contracts/include/aerodt/digital_twin/contracts/sensor_frame.hpp) · [데크 좌표](../../../digital_twin/contracts/landing_assist.py) · [기존 모사 센서 패키지](../../../digital_twin/model_library/packages/landing_assist_sensors/v1/sensor_rig.json)

**손계산 예제.** 32×24 영상의 두 카메라는 전방을 보고 초점거리 (20,20) px, 주점 (15,11) px를 쓴다. 오른쪽 센서는 왼쪽에서 광학 x로 0.4 m 떨어져 있다. 기체 좌표 (4, −0.4, −0.2) m인 점은 좌측 광학 좌표 (0.4, 0.2, 4), 우측 (0, 0.2, 4)다. 픽셀은 좌 (17,12), 우 (15,12)이며 같은 점의 RGB는 (245,36,62)다. `20 × 0.4 / (17−15) = 4 m`다.

픽셀 중심은 정수 좌표, 좌상단 중심은 (0,0)이다. (3,2)에서 폭 24·높이 18을 자르고 48×36으로 키우면 `u′=(u−3+0.5)×2−0.5`, `v′=(v−2+0.5)×2−0.5`다. 초점거리는 (40,40), 주점은 (24.5,18.5), 같은 점은 좌 (28.5,20.5)·우 (24.5,20.5)다. 시차도 4 px로 커져 깊이는 4 m다. `Calibration.crop_resize`는 새 보정 ID로 이 값을 반환한다.

## 가시 정답과 예측

라벨 표 버전은 정수 **1**이다.

| 값 | 의미 | 개체 번호 |
| ---: | --- | --- |
| 0 | 관측된 배경 | 0 |
| 1 | 착륙면 | 0 |
| 2 | 착륙면 표식 | 0 |
| 3 | 보이는 사람 | 에피소드 안의 양의 정수 |
| 4 | 보이는 카트 | 에피소드 안의 양의 정수 |
| 5 | 기타 보이는 장애물 | 0 |
| 255 | 의미 라벨 무시 또는 의미 예측 미확인 | 0 |

착륙면 평가는 1과 2의 합집합, 의미 정답의 무시 마스크는 `labels == 255`다. 정답·예측 모두 키, `capture_ns, calibration_id, width_px, height_px, rgb_sha256`로 **원본 참조 영상**에 결합한다. 정답·예측 JSONL의 행 순서는 키 대응과 무관하다. 모든 평면의 크기는 참조 영상의 (높이, 너비)다.

| 파일 | 값과 검사 |
| --- | --- |
| `targets/<split>/frames.jsonl` | `labels`는 uint8, `instances`는 little-endian uint16이다. 각 분할에는 그 분할에 속하는 모든 노출의 행이 하나씩 있다. 픽셀별 `z_m`은 little-endian float32, `depth_valid`는 bool이다. 독립 깊이 정답이 없는 경우 둘 다 null이다. 유효 z는 유한하고 양수이며, 무효 z는 NaN이다. |
| `targets/<split>/instances.json` | `instances` 목록의 `(episode_id,instance_id)`는 고정된 `class_id` 하나에 대응한다. 좌우와 여러 노출에서 같은 개체 번호를 유지한다. |
| `targets/<split>/events.jsonl` | `episode_id, camera_id, instance_id, class_id, kind, start_ns, end_ns`. 노출 시계의 반열린 구간 `[start_ns,end_ns)`에 `visible`이면 개체가 가시 마스크에 있고 `occluded`이면 완전히 가려져 마스크에 없다. 예제 e02의 사람 11은 기둥 뒤 가림 사건으로만 확인한다. |
| `semantic.jsonl` | `model_version, label_version, labels, confidence, valid, reason`. `labels`는 uint8, 신뢰도는 little-endian float32다. 유효 예측은 클래스 0~5와 [0,1] 신뢰도, 미확인 픽셀은 255와 NaN이다. |
| `geometry.jsonl` | `model_version, z_m, valid, reason`. 깊이와 유효성은 정답과 같은 단위를 쓴다. 단안의 스테레오 거리 결과는 유효 픽셀이 0개인 행으로도 남긴다. |

예측의 `valid`는 bool, `reason`은 픽셀별 uint8이다. 코드는 0 유효, 1 짝 없음, 2 노출 시차 초과, 3 보정 없음, 4 무늬 부족, 5 가림, 6 유효하지 않은 시차, 7 역투영 범위 밖, 8 영상 품질 부족, 9 모델 판단 유보다. 유효 마스크는 `reason == 0`과 일치해야 한다. 한 예측 파일은 한 모델·설정 버전의 키를 중복 없이 기록한다. 추론 구간의 예상 키 집합과의 완전성 및 점수는 채점기에서 검사한다. 예제 예측기는 RGB의 색 점을 찾아 두 관측이 일치하는 픽셀에서만 거리를 계산한다. [예측 입출력](../../../user_application/landing_assist/camera_predictions.py) · [실행 예제](../../../user_application/apps/landing_assist/camera_example.py)

## 자료 지문

`content_sha256`에는 `dataset.json`, `splits.json`, `inputs/`와 `targets/` 아래의 모든 파일이 참여한다. 자기 참조를 피하기 위해 `dataset.json`만 `content_sha256` 필드를 뺀 뒤 키 정렬·비ASCII 보존·공백 없는 JSON·끝 LF 한 개로 직렬화한다. 나머지 파일은 저장된 바이트 그대로다. 상대 POSIX 이름 순으로 각 파일의 `UTF8(경로) || 0x00 || SHA256(내용)의 32바이트`를 이어 SHA-256을 계산한다. 실행 ID·시각·예측은 자료 지문 밖에 있다. 실행의 `handoff.json`은 별도로 입력 소스·출력 파일별 실제 SHA-256과 시험 결과를 보관한다. [독립 재계산 시험](../../tests/integration/landing_camera/test_contracts.py)
