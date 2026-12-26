"""The flight a controller tuning is judged by. Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/tuning_course.hpp."""

from foundation.native import load

_native = load("tuning_course")
STEP_S = _native.STEP_S
floor_of = _native.floor_of
course_cost = _native.course_cost
SEGMENTS = {
    "hover": dict(name="호버", name_en="Hover", tip="수직속도, 전진속도, 요 계단응답과 정지비행 유지"),
    "transition": dict(name="천이", name_en="Conversion", tip="호버에서 순항까지 천이 중 고도와 자세"),
    "cruise": dict(name="고정익 순항", name_en="Wing-borne cruise", tip="순항 고도와 속도 유지, 상승 계단응답, 선회"),
    "reconversion": dict(name="복귀 천이", name_en="Reconversion", tip="순항에서 호버로 돌아오는 동안 고도와 자세"),
}


def fly_course(flight, segments, preset=None):
    """Fly the chosen parts with a candidate tuning. Answers {metrics, failed, sim_s}; a failed flight keeps what it measured."""
    return _native.fly_course(flight.runtime, segments, preset)
