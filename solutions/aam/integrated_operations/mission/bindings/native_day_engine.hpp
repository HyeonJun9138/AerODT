#pragma once

// The engine of a day, as it lives inside an object of the Python class ScenarioEngine.
//
// The object is kept alive here, not only by the session: a thread that flies the day without the interpreter lock may be the
// last one that needs it. Where somebody listens with a function of his own to what the fleet is, on the engine (`states`) or on
// the recorder (`track`), the fleet is read from the rows of `states()`.

#include <atomic>
#include <functional>
#include <memory>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/solutions/aam/mission/scenario_day_engine.hpp"
#include "aircraft_rows.hpp"

namespace aerodt::solutions::aam::mission {

class NativeDayEngine final : public ScenarioDayEngine {
 public:
  // With the interpreter lock.
  explicit NativeDayEngine(const py::object& engine) : ScenarioDayEngine(Keep(engine)), kept_(engine.ptr()) {}
  ~NativeDayEngine() override {
    const py::gil_scoped_acquire lock;
    rows_.release().dec_ref();
  }

  // For the garbage collector: one of the references to the object is of this one.
  [[nodiscard]] PyObject* Kept() const { return kept_; }
  // Python code has the day: what sits in the seats is looked at again before the next step.
  void LookAgain() const { look_again_ = true; }
  // Before C++ asks the engine something outside of a step. That step then need not look at the seats once more.
  void LookNow() const {
    if (!look_again_) return;
    Engine().LookAtSeats();
    look_again_ = false;  // not when it threw: then the step looks as well, and the day hears of it
  }

  // The rows of the next fleets are kept, for a recorder that is told by a function of Python.
  void KeepRows(bool keep) {
    if (keep == keep_rows_) return;
    const py::gil_scoped_acquire lock;
    keep_rows_ = keep;
    if (!keep) rows_ = py::object();
  }
  // Those of the last fleet, for whoever has the interpreter lock. Null when they are not kept: that much the day's lock tells.
  [[nodiscard]] const py::object& Rows() const { return rows_; }
  // Whether a step, a picture of the fleet or its rows need the interpreter lock.
  [[nodiscard]] bool AsksPython() const { return keep_rows_ || !PythonParts().empty(); }

  double AdvancePlayback(double to_s, const std::function<bool()>& enough) override {
    // Python code in a step can change them as well, so a day that has some is looked at every time.
    Engine().seats_known = !look_again_.exchange(false) && !AsksPython();
    return ScenarioDayEngine::AdvancePlayback(to_s, enough);
  }
  [[nodiscard]] std::vector<engine::simulation::AircraftNow> Fleet() const override {
    return keep_rows_ || Engine().HasStatesOfItsOwn() ? FleetOfRows() : ScenarioDayEngine::Fleet();
  }

 private:
  [[nodiscard]] static std::shared_ptr<engine::simulation::ScenarioEngine> Keep(const py::object& engine) {
    auto* const native = engine.cast<engine::simulation::ScenarioEngine*>();
    engine.inc_ref();
    return {native, [kept = engine.ptr()](engine::simulation::ScenarioEngine*) {
              const py::gil_scoped_acquire lock;
              Py_DECREF(kept);
            }};
  }

  [[nodiscard]] std::vector<engine::simulation::AircraftNow> FleetOfRows() const {
    const py::gil_scoped_acquire lock;
    const py::object states = py::handle(kept_).attr("states")();
    if (keep_rows_) rows_ = states;
    std::vector<engine::simulation::AircraftNow> fleet;
    for (const py::handle row : states) fleet.push_back(ReadAircraftAndDeck(row, Engine()));
    return fleet;
  }

  PyObject* kept_;
  mutable std::atomic<bool> look_again_{true};
  bool keep_rows_{false};
  mutable py::object rows_;
};

}  // namespace aerodt::solutions::aam::mission
