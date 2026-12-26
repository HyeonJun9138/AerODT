"""Delivered ctrl_00 feature coordinates; read-only adaptation, not guidance.

The training projection deliberately uses 111320 m/degree, not geodesic ENU.
Native SimpleFlight does not expose every training feature. Derived/assumed
inputs must travel with the warning below and are not measured controller data.
Calculated in C++ (intelligence/prediction/uam/src/uam_features.cpp).
"""
from foundation.native import load

_native = load('uam_features')

ORIGIN_LAT, ORIGIN_LON = _native.ORIGIN_LAT, _native.ORIGIN_LON
METRES_PER_DEGREE = _native.METRES_PER_DEGREE
LONGITUDE_SCALE = _native.LONGITUDE_SCALE
INPUT_QUALITY = ('연구용 비교: 각속도는 자세 이력의 차분, 바람은 0 가정, 유효 속도 명령은 '
                 '현재 임무 구간의 계획 속도로 근사합니다. 횡방향 오차는 활성 구간 기준입니다. '
                 '시간 입력은 실제 출발 후 경과 초입니다. '
                 '학습 제어기 ctrl_00과 현재 SimpleFlight의 차이가 있어 실제 비행 예측 정확도는 별도 검증이 필요합니다.')
local_position = _native.local_position
local_to_ecef = _native.local_to_ecef
route_points = _native.route_points
feature_sample = _native.feature_sample
