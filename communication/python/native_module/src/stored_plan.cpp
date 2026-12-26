#include "aerodt/communication/python/stored_plan.hpp"

#include <stdexcept>
#include <string_view>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::communication::python {

namespace py = pybind11;
namespace simulation = engine::simulation;
using foundation::geodesy::Geodetic;
using foundation::numeric::CompensatedSum;
using models::FlightMode;
using models::FlightStage;

namespace {

struct Names {
  Key legs{"legs"}, totals{"totals"}, path{"path"}, stage{"stage"}, kind{"kind"};
  Key start_s{"start_s"}, end_s{"end_s"}, duration_s{"duration_s"}, distance_m{"distance_m"}, speed_mps{"speed_mps"};
  Key battery_start_pct{"battery_start_pct"}, battery_end_pct{"battery_end_pct"};
  Key tilt_start_deg{"tilt_start_deg"}, tilt_end_deg{"tilt_end_deg"};
  Key ground_motion{"ground_motion"}, times_s{"times_s"}, distances_m{"distances_m"}, speeds_mps{"speeds_mps"};
  Key headings_deg{"headings_deg"}, heading_alignment{"heading_alignment"}, from_deg{"from_deg"};
  Key msl{"msl"}, multirotor{"multirotor"}, transition{"transition"}, fixed_wing{"fixed_wing"};
  // Of a state.
  Key t{"t"}, leg{"leg"}, f{"f"}, mode{"mode"}, latitude{"latitude"}, longitude{"longitude"}, altitude_m{"altitude_m"};
  Key datum{"datum"}, heading_deg{"heading_deg"}, pitch_deg{"pitch_deg"}, tilt_deg{"tilt_deg"};
  Key battery_pct{"battery_pct"}, distance_done_m{"distance_done_m"};
};

[[nodiscard]] const Names& Name() {
  static const Names names;
  return names;
}

// `sum()`: whole numbers among the metres are added the way Python adds them.
void Add(CompensatedSum& sum, py::handle metres) {
  if (PyLong_Check(metres.ptr())) {
    sum.AddInteger(py::cast<std::int64_t>(metres));
  } else {
    sum.Add(Real(metres));
  }
}

[[nodiscard]] const Key& ModeName(FlightMode mode) {
  if (mode == FlightMode::kFixedWing) return Name().fixed_wing;
  return mode == FlightMode::kTransition ? Name().transition : Name().multirotor;
}

}  // namespace

// ---- values ------------------------------------------------------------------------------------

double LooseReal(py::handle value) {
  if (PyFloat_CheckExact(value.ptr())) return PyFloat_AS_DOUBLE(value.ptr());
  const auto number = py::reinterpret_steal<py::object>(PyNumber_Float(value.ptr()));
  if (!number) throw py::error_already_set();
  return PyFloat_AS_DOUBLE(number.ptr());
}

double RealOr(py::handle record, const Key& name, double fallback) {
  const py::object value = FilledIf(record, name);
  return value ? LooseReal(value) : fallback;
}

py::object FilledIf(py::handle record, const Key& name) {
  if (!record) return {};
  py::object value = FieldIf(record, name);
  return Truthy(value) ? value : py::object();
}

bool Says(py::handle value, std::string_view text) { return PyUnicode_Check(value.ptr()) && Text(value) == text; }

py::object ItemOf(py::handle sequence, std::size_t index) {
  PyObject* const item = PySequence_GetItem(sequence.ptr(), static_cast<Py_ssize_t>(index));
  if (!item) throw py::error_already_set();
  return py::reinterpret_steal<py::object>(item);
}

void Put(py::handle record, const Key& name, py::handle value) {
  const int refused = PyDict_CheckExact(record.ptr()) ? PyDict_SetItem(record.ptr(), name.ptr(), value.ptr())
                                                      : PyObject_SetItem(record.ptr(), name.ptr(), value.ptr());
  if (refused) throw py::error_already_set();
}

void Put(py::handle record, const Key& name, double value) { Put(record, name, py::float_(value)); }

double RateFrom(py::handle rate_hz) {
  double rate = 0.0;
  try {
    rate = LooseReal(rate_hz);
  } catch (const py::error_already_set& error) {
    if (!error.matches(PyExc_TypeError) && !error.matches(PyExc_ValueError)) throw;
    throw std::invalid_argument("rate_hz: number expected");
  }
  simulation::RequireRate(rate);
  return rate;
}

// ---- legs --------------------------------------------------------------------------------------

Geodetic PointOf(py::handle point) {
  const double latitude_deg = Real(ItemOf(point, 1));
  const double longitude_deg = Real(ItemOf(point, 0));
  return {.latitude_deg = latitude_deg, .longitude_deg = longitude_deg, .altitude_m = Real(ItemOf(point, 2))};
}

std::vector<Geodetic> PointsOf(py::handle leg) {
  std::vector<Geodetic> points;
  const py::object path = FilledIf(leg, Name().path);
  if (!path) return points;
  const Items items(path);
  points.reserve(items.Size());
  for (std::size_t i = 0; i < items.Size(); ++i) points.push_back(PointOf(items[i]));
  return points;
}

std::shared_ptr<const models::GroundMotionProfile> TaxiOf(py::handle leg) {
  const py::object record = FilledIf(leg, Name().ground_motion);
  if (!record) return nullptr;
  auto motion = std::make_shared<models::GroundMotionProfile>();
  const py::object times = Field(record, Name().times_s);
  const py::object distances = Field(record, Name().distances_m);
  const py::object speeds = Field(record, Name().speeds_mps);
  motion->times_s = Reals(times);
  motion->distances_m = Reals(distances);
  motion->speeds_mps = Reals(speeds);
  if (const py::object headings = FilledIf(record, Name().headings_deg)) motion->headings_deg = Reals(headings);
  if (const py::object alignment = FilledIf(record, Name().heading_alignment)) {
    const py::object start = FieldIf(alignment, Name().start_s);
    motion->heading_alignment = models::HeadingAlignment{.from_deg = Real(Field(alignment, Name().from_deg)),
                                                         .duration_s = Real(Field(alignment, Name().duration_s)),
                                                         .start_s = start ? Real(start) : 0.0};
  }
  return motion;
}

FlightStage StageOf(py::handle leg) {
  const py::object stage = Field(leg, Name().stage);
  return PyUnicode_Check(stage.ptr()) ? models::StageOf(Text(stage)) : FlightStage::kOther;
}

py::object LegsOf(py::handle plan) {
  py::object legs = FilledIf(plan, Name().legs);
  return legs ? legs : py::object(py::list());
}

double DurationOf(py::handle plan) {
  const py::object totals = FilledIf(plan, Name().totals);
  return totals ? RealOr(totals, Name().duration_s, 0.0) : 0.0;
}

StoredLegs::StoredLegs(py::handle legs) : legs_(legs), read_(legs_.Size()) {}

double StoredLegs::EndOf(std::size_t leg) {
  std::optional<double>& end_s = read_[leg].end_s;
  if (!end_s) end_s = Real(Field(legs_[leg], Name().end_s));
  return *end_s;
}

const simulation::WalkedLeg& StoredLegs::At(std::size_t index) {
  std::optional<simulation::WalkedLeg>& read = read_[index].leg;
  if (read) return *read;
  const py::handle record = legs_[index];
  simulation::WalkedLeg leg;
  leg.end_s = EndOf(index);
  leg.start_s = Real(Field(record, Name().start_s));
  leg.way = simulation::LegWay(PointsOf(record));
  leg.taxi = TaxiOf(record);
  // Only a plan that was timed again is asked how long a leg takes, and there every leg says it with a number.
  if (const py::object duration = FieldIf(record, Name().duration_s); duration && PyNumber_Check(duration.ptr())) {
    leg.duration_s = Real(duration);
  }
  leg.battery_start_pct = Real(Field(record, Name().battery_start_pct));
  leg.battery_end_pct = Real(Field(record, Name().battery_end_pct));
  leg.stage = StageOf(record);
  CompensatedSum flown;
  for (std::size_t i = 0; i < index; ++i) Add(flown, Field(legs_[i], Name().distance_m));
  leg.flown_before_m = flown.Value();
  leg.distance_m = Real(Field(record, Name().distance_m));
  return read.emplace(std::move(leg));
}

const simulation::LegMotion& StoredLegs::MotionOf(std::size_t index) {
  std::optional<simulation::LegMotion>& read = read_[index].motion;
  if (read) return *read;
  const py::handle record = legs_[index];
  const simulation::WalkedLeg& leg = At(index);
  simulation::LegMotion motion{.tilt_start_deg = RealOr(record, Name().tilt_start_deg, 0.0),
                               .tilt_end_deg = RealOr(record, Name().tilt_end_deg, 0.0)};
  const py::object kind = Field(record, Name().kind);
  if (Says(kind, "air") && leg.distance_m > 1) motion.pitch_deg = simulation::NosePitch(leg.way.ClimbM(), leg.distance_m);
  // A charge that covers no ground has no speed; one that does is asked for its own.
  if (leg.stage != FlightStage::kCharge || (!Says(kind, "vertical") && leg.distance_m > 0)) {
    const py::object speed = Field(record, Name().speed_mps);
    if (!leg.taxi) motion.speed_mps = Real(speed);
  }
  return read.emplace(motion);
}

// ---- rows --------------------------------------------------------------------------------------

py::object DatumOf(py::handle leg, std::size_t stretch) {
  const py::object path = FilledIf(leg, Name().path);
  const Items points(path);
  const py::handle point = points[stretch];
  if (py::len(point) > 3) return ItemOf(point, 3);
  return py::reinterpret_borrow<py::object>(Name().msl.ptr());
}

py::dict PlaceRow(const simulation::FlightState& state, const StoredLegs& legs, std::size_t stage_leg) {
  const py::handle goal = legs.Record(stage_leg);
  py::dict row;
  Put(row, Name().t, state.time_s);
  Put(row, Name().leg, py::int_(state.leg));
  Put(row, Name().f, state.share);
  Put(row, Name().stage, Field(goal, Name().stage));
  Put(row, Name().kind, Field(goal, Name().kind));
  Put(row, Name().mode, ModeName(state.mode).ptr());
  Put(row, Name().latitude, state.latitude_deg);
  Put(row, Name().longitude, state.longitude_deg);
  Put(row, Name().altitude_m, state.altitude_m);
  Put(row, Name().datum, DatumOf(legs.Record(state.leg), state.stretch));
  return row;
}

py::dict RowOf(const simulation::FlightState& state, const StoredLegs& legs) {
  py::dict row = PlaceRow(state, legs, state.leg);
  Put(row, Name().heading_deg, state.heading_deg);
  Put(row, Name().pitch_deg, state.pitch_deg);
  Put(row, Name().tilt_deg, state.tilt_deg);
  Put(row, Name().speed_mps, state.speed_mps);
  Put(row, Name().battery_pct, state.battery_pct);
  Put(row, Name().distance_done_m, state.distance_done_m);
  return row;
}

py::dict StageCounts(const StoredLegs& legs, std::span<const std::size_t> stage_legs) {
  py::dict counts;
  for (std::size_t at = 0; at < stage_legs.size();) {
    const std::size_t leg = stage_legs[at];
    const std::size_t before = at;
    while (at < stage_legs.size() && stage_legs[at] == leg) ++at;
    const py::object stage = Field(legs.Record(leg), Name().stage);
    PyObject* const known = PyDict_GetItemWithError(counts.ptr(), stage.ptr());
    if (!known && PyErr_Occurred()) throw py::error_already_set();
    counts[stage] = (known ? py::cast<std::size_t>(py::handle(known)) : 0) + (at - before);
  }
  return counts;
}

}  // namespace aerodt::communication::python
