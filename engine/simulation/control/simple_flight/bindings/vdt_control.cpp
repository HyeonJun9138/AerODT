#include <array>
#include <cstddef>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/engine/control/vdt_controller.hpp"
#include "aerodt/engine/simulation/actuation/rotor_speed.hpp"
#include "aerodt/engine/simulation/control/simple_flight/attitude_tracking.hpp"

// The attitude law of SimpleFlight, its bounded solve for the seven actuators of a KP-2, and the searches over a
// variable-pitch rotor, for callers in Python. C++ calls the headers above itself.

namespace control = aerodt::engine::control;
using namespace aerodt::communication::python;
using aerodt::engine::simulation::actuation::VariablePitchRotor;
using aerodt::foundation::math::Matrix3;
using aerodt::foundation::math::Vector3;

namespace {

template <std::size_t Count>
[[nodiscard]] std::array<double, Count> Numbers(const py::handle& list) {
  const Items items(list);
  if (items.Size() != Count) {
    throw std::invalid_argument("SimpleFlight 입력의 원소 수는 " + std::to_string(Count) + "개여야 합니다.");
  }
  std::array<double, Count> numbers;
  for (std::size_t i = 0; i < Count; ++i) numbers[i] = Real(items[i]);
  return numbers;
}
[[nodiscard]] Vector3 VectorFrom(const py::handle& list) {
  const auto [x, y, z] = Numbers<3>(list);
  return {x, y, z};
}

[[nodiscard]] control::ActuatorEffects EffectsFrom(const py::handle& columns) {
  const Items list(columns);
  control::ActuatorEffects effects;
  bool fits = list.Size() == effects.size();
  for (std::size_t i = 0; fits && i < effects.size(); ++i) {
    const Items column(list[i]);
    fits = column.Size() == effects[i].size();
    for (std::size_t axis = 0; fits && axis < effects[i].size(); ++axis) effects[i][axis] = Real(column[axis]);
  }
  if (!fits) throw std::invalid_argument("힘 배분에는 각 6개 성분을 가진 7개 구동기 열이 필요합니다.");
  return effects;
}

// A table row after row; nothing when one of its sides has another length.
[[nodiscard]] std::optional<std::vector<double>> GridFrom(const py::handle& table, std::size_t rows, std::size_t columns) {
  const Items list(table);
  if (list.Size() != rows) return std::nullopt;
  std::vector<double> values;
  values.reserve(rows * columns);
  for (std::size_t i = 0; i < rows; ++i) {
    const Items row(list[i]);
    if (row.Size() != columns) return std::nullopt;
    for (std::size_t j = 0; j < columns; ++j) values.push_back(Real(row[j]));
  }
  return values;
}

// An airframe as the attitude law sees it.
struct SimpleFlight {
  Matrix3 inertia;
};

// The drive of one rotor with tables of its own.
class PitchRotor {
 public:
  struct Tables {
    std::vector<double> advance;
    std::vector<double> pitch;
    std::vector<double> ct;
    std::vector<double> cp;
  };

  PitchRotor(Tables tables, const VariablePitchRotor& drive) : tables_(std::move(tables)), drive_(drive) {
    drive_.advance = tables_.advance.data();
    drive_.pitch = tables_.pitch.data();
    drive_.ct = tables_.ct.data();
    drive_.cp = tables_.cp.data();
  }
  PitchRotor(const PitchRotor&) = delete;  // the drive looks into the tables
  PitchRotor& operator=(const PitchRotor&) = delete;

  [[nodiscard]] double Limit(double speed, double pitch, double density, double voltage) const {
    return drive_.Valid() ? drive_.Limit(speed, pitch, density, voltage) : kNoRotor;
  }
  [[nodiscard]] double SpeedFor(double thrust, double speed, double pitch, double density, double top) const {
    return drive_.Valid() ? drive_.SpeedFor(thrust, speed, pitch, density, top) : kNoRotor;
  }

 private:
  static constexpr double kNoRotor = -1.0;  // the answer for a motor whose data make no sense
  Tables tables_;
  VariablePitchRotor drive_;
};

}  // namespace

AERODT_PYTHON_BINDING(vdt_control) {
  py::class_<PitchRotor>(module, "PitchRotor", "The searches over the speed of one rotor, in turns per second.")
      .def("limit", &PitchRotor::Limit, py::arg("speed"), py::arg("pitch"), py::arg("density"), py::arg("voltage"))
      .def("speed_for", &PitchRotor::SpeedFor, py::arg("thrust"), py::arg("speed"), py::arg("pitch"), py::arg("density"),
           py::arg("top"));

  py::class_<SimpleFlight>(module, "VdtSimpleFlight")
      .def(py::init([](const py::object& inertia) { return SimpleFlight{Matrix3{Numbers<9>(inertia)}}; }), py::arg("inertia"))
      .def_property_readonly("inertia", [](const SimpleFlight& self) { return self.inertia.values; })
      .def("torque", [](const SimpleFlight& self, const py::object& errors, const py::object& rate_goal,
                        const py::object& rates, const py::object& gains) {
        const Vector3 error = VectorFrom(errors), wanted = VectorFrom(rate_goal), measured = VectorFrom(rates);
        const auto [attitude, yaw, damping] = Numbers<3>(gains);
        const Vector3 torque = aerodt::engine::simulation::control::simple_flight::TrackAttitude(
            self.inertia, error, wanted, measured, attitude, yaw, damping);
        return py::make_tuple(torque.x, torque.y, torque.z);
      }, py::arg("errors"), py::arg("rate_goal"), py::arg("rates"), py::arg("gains"))
      .def("allocate", [](const SimpleFlight&, const py::object& columns, const py::object& target) {
        const control::ActuatorEffects effects = EffectsFrom(columns);
        const auto [actuators, solved] = control::SolveWrench(effects, Numbers<std::tuple_size_v<control::Wrench>>(target));
        return py::make_tuple(py::tuple(py::cast(actuators)), solved);
      }, py::arg("columns"), py::arg("target"))
      .def("variable_pitch_solver",
           [](const SimpleFlight&, const py::object& advance, const py::object& pitch, const py::object& ct,
              const py::object& cp, double diameter, double diameter4, double diameter5, double gear, double efficiency,
              double rpm_limit, double kv, double kt, double resistance, double friction,
              double current_limit) -> std::unique_ptr<PitchRotor> {
             PitchRotor::Tables tables{.advance = Reals(advance), .pitch = Reals(pitch), .ct = {}, .cp = {}};
             const std::size_t rows = tables.advance.size(), columns = tables.pitch.size();
             if (rows < 2 || columns < 2) return nullptr;
             auto thrust = GridFrom(ct, rows, columns);
             auto power = GridFrom(cp, rows, columns);
             if (!thrust || !power) return nullptr;
             tables.ct = std::move(*thrust);
             tables.cp = std::move(*power);
             const VariablePitchRotor drive{rows,     columns,   nullptr,    nullptr,  nullptr,    nullptr,
                                            diameter, diameter4, diameter5,  gear,     efficiency, rpm_limit,
                                            kv,       kt,        resistance, friction, current_limit};
             return std::make_unique<PitchRotor>(std::move(tables), drive);
           },
           py::arg("advance"), py::arg("pitch"), py::arg("ct"), py::arg("cp"), py::kw_only(), py::arg("diameter") = 0.0,
           py::arg("diameter4") = 0.0, py::arg("diameter5") = 0.0, py::arg("gear") = 0.0, py::arg("efficiency") = 0.0,
           py::arg("rpm_limit") = 0.0, py::arg("kv") = 0.0, py::arg("kt") = 0.0, py::arg("resistance") = 0.0,
           py::arg("friction") = 0.0, py::arg("current_limit") = 0.0,
           "One rotor with its own copy of the tables; None for tables that no search can use.");
}
