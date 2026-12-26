#pragma once

// A flight plan as Python keeps it, a dict, for the calculations that walk one (engine/simulation/flight_simulation.hpp).
//
// A plan comes from the planner, from a file or from a test. A leg is read when the flight gets to it, and once: a plan is
// refused for what this flight needs, with the error that Python has for it, and not for what another calculation asks.

#include <pybind11/pybind11.h>

#include <cstddef>
#include <memory>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/engine/simulation/flight_simulation.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/models/ground_motion.hpp"

namespace aerodt::communication::python {

// ---- values ------------------------------------------------------------------------------------

// `float(value)`: a text that says a number will do.
[[nodiscard]] double LooseReal(pybind11::handle value);
// `float(record.get(name) or fallback)`
[[nodiscard]] double RealOr(pybind11::handle record, const Key& name, double fallback);
// `record.get(name) or {}`; an empty handle for the empty one, and nothing is in an empty one.
[[nodiscard]] pybind11::object FilledIf(pybind11::handle record, const Key& name);

// `value == text`
[[nodiscard]] bool Says(pybind11::handle value, std::string_view text);
// `sequence[index]`; what has no such item says so in its own words.
[[nodiscard]] pybind11::object ItemOf(pybind11::handle sequence, std::size_t index);

// `record[name] = value`
void Put(pybind11::handle record, const Key& name, pybind11::handle value);
void Put(pybind11::handle record, const Key& name, double value);

// How many states a second somebody asks for. Throws std::invalid_argument for what is no number or too many or too few.
[[nodiscard]] double RateFrom(pybind11::handle rate_hz);

// ---- legs --------------------------------------------------------------------------------------

// [longitude, latitude, height, what the height is measured from]
[[nodiscard]] foundation::geodesy::Geodetic PointOf(pybind11::handle point);
[[nodiscard]] std::vector<foundation::geodesy::Geodetic> PointsOf(pybind11::handle leg);
// How a taxi is driven; nothing for a leg without `ground_motion`.
[[nodiscard]] std::shared_ptr<const models::GroundMotionProfile> TaxiOf(pybind11::handle leg);
[[nodiscard]] models::FlightStage StageOf(pybind11::handle leg);  // KeyError when it says none

// `plan.get("legs") or []`
[[nodiscard]] pybind11::object LegsOf(pybind11::handle plan);
// `totals.duration_s`, 0 for a plan that does not say it.
[[nodiscard]] double DurationOf(pybind11::handle plan);

class StoredLegs final : public engine::simulation::WalkedLegs {
 public:
  explicit StoredLegs(pybind11::handle legs);

  [[nodiscard]] std::size_t Count() const override { return legs_.Size(); }
  [[nodiscard]] double EndOf(std::size_t leg) override;
  [[nodiscard]] const engine::simulation::WalkedLeg& At(std::size_t leg) override;
  [[nodiscard]] const engine::simulation::LegMotion& MotionOf(std::size_t leg) override;

  [[nodiscard]] pybind11::handle Record(std::size_t leg) const { return legs_[leg]; }

 private:
  struct Read {
    std::optional<double> end_s;
    std::optional<engine::simulation::WalkedLeg> leg;
    std::optional<engine::simulation::LegMotion> motion;
  };

  Items legs_;
  std::vector<Read> read_;
};

// What walking over the legs answers, with the errors of Python: nothing can be taken from a place that is None.
template <typename Calculation>
[[nodiscard]] auto OnItsWay(Calculation&& calculation) {
  try {
    return calculation();
  } catch (const engine::simulation::LegWithoutWay& problem) {
    throw pybind11::type_error(problem.what());
  }
}

// ---- rows --------------------------------------------------------------------------------------

// What the height of a state is measured from: the word of the point its stretch begins with, "msl" for one that says nothing.
[[nodiscard]] pybind11::object DatumOf(pybind11::handle leg, std::size_t stretch);

// A state as it is stored, and only the first half of it: when and where, in the stage of `stage_leg`.
[[nodiscard]] pybind11::dict RowOf(const engine::simulation::FlightState& state, const StoredLegs& legs);
[[nodiscard]] pybind11::dict PlaceRow(const engine::simulation::FlightState& state, const StoredLegs& legs,
                                      std::size_t stage_leg);

// `{stage: how many states}` in the order the flight got to them; the leg whose stage each state goes by.
[[nodiscard]] pybind11::dict StageCounts(const StoredLegs& legs, std::span<const std::size_t> stage_legs);

}  // namespace aerodt::communication::python
