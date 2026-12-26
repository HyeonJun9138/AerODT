#include "aerodt/engine/runtime/runtime_vdt_kp2.hpp"

#include <array>
#include <cstddef>
#include <memory>
#include <span>
#include <stdexcept>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_wind.hpp"

// JSBSim as the plant of a KP-2: a Python object that answers `plant[name]`, takes `plant[name] = value` and can `run()`.

namespace control = aerodt::engine::control;
namespace runtime = aerodt::engine::runtime;
namespace simulation = aerodt::engine::simulation;
using namespace aerodt::communication::python;
using aerodt::foundation::math::Vector3;
using aerodt::foundation::records::Json;
using runtime::Kp2PlantPort;
using runtime::Kp2Runtime;

namespace {

// Numbers under names that were made into Python texts once.
class PythonGroup final : public Kp2PlantPort::Group {
 public:
  PythonGroup(py::object plant, const std::vector<std::string>& names) : plant_(std::move(plant)) {
    for (const std::string& name : names) names_.push_back(py::str(name));
  }
  ~PythonGroup() override {
    const py::gil_scoped_acquire lock;
    names_.clear();
    plant_ = py::object();
  }
  PythonGroup(const PythonGroup&) = delete;
  PythonGroup& operator=(const PythonGroup&) = delete;

  void Read(std::span<double> values) const override {
    const py::gil_scoped_acquire lock;
    Require(values.size());
    for (std::size_t i = 0; i < names_.size(); ++i) {
      const auto value = py::reinterpret_steal<py::object>(PyObject_GetItem(plant_.ptr(), names_[i].ptr()));
      if (!value) ThrowPythonError(py::error_already_set());
      values[i] = Real(value);
    }
  }
  void Write(std::span<const double> values) override {
    const py::gil_scoped_acquire lock;
    Require(values.size());
    for (std::size_t i = 0; i < names_.size(); ++i) {
      if (PyObject_SetItem(plant_.ptr(), names_[i].ptr(), py::float_(values[i]).ptr()) != 0)
        ThrowPythonError(py::error_already_set());
    }
  }

 private:
  void Require(std::size_t count) const {
    if (count != names_.size()) throw std::logic_error("a group of the plant is read or written as a whole");
  }

  py::object plant_;
  std::vector<py::str> names_;
};

// JSBSim says that a flight broke down with a RuntimeError, which whoever flies a case or a tuning course survives.
//
// It knows neither the runtime nor the power train, so there is no circle the garbage collector would have to find.
class PythonPlant final : public Kp2PlantPort {
 public:
  explicit PythonPlant(py::object plant) : plant_(std::move(plant)), run_(plant_.Get().attr("run")) {}

  [[nodiscard]] double Read(const std::string& name) const override {
    const py::gil_scoped_acquire lock;
    return Real(py::object(plant_.Get()[py::str(name)]));
  }
  void Write(const std::string& name, double value) override {
    const py::gil_scoped_acquire lock;
    plant_.Get()[py::str(name)] = value;
  }
  [[nodiscard]] std::unique_ptr<Group> GroupOf(const std::vector<std::string>& names) override {
    const py::gil_scoped_acquire lock;
    return std::make_unique<PythonGroup>(plant_.Get(), names);
  }
  [[nodiscard]] bool RunInitial() override {
    const py::gil_scoped_acquire lock;
    return Truthy(plant_.Get().attr("run_ic")());
  }
  [[nodiscard]] bool Run() override {
    const py::gil_scoped_acquire lock;
    return CallPython<bool>("run", run_.Get());
  }
  [[nodiscard]] std::vector<std::string> Catalog() const override {
    const py::gil_scoped_acquire lock;
    std::vector<std::string> described;
    const py::object catalog = plant_.Get().attr("get_property_catalog")();
    for (const py::handle line : catalog) described.push_back(line.cast<std::string>());
    return described;
  }
  [[nodiscard]] std::shared_ptr<void> Hold() const override { return std::make_shared<py::gil_scoped_acquire>(); }

 private:
  HeldObject plant_;
  HeldObject run_;
};

// A flight Python made. A wind field written in Python may lead back to it.
class RuntimeForPython final : public Kp2Runtime, public HoldsPython {
 public:
  using Kp2Runtime::Kp2Runtime;

  int VisitPython(visitproc visit, void* arg) const override { return VisitWind(WindSetting().field.get(), visit, arg); }
  // A circle never consists of flights alone: the Python objects in it let go.
  void ReleasePython() override {}
};

[[nodiscard]] py::tuple TupleOf(const Vector3& vector) { return py::make_tuple(vector.x, vector.y, vector.z); }
template <std::size_t Count>
[[nodiscard]] py::tuple TupleOf(const std::array<double, Count>& values) {
  return py::tuple(py::cast(values));
}

// What the law was shown, under the names a plant in Python gives it.
[[nodiscard]] py::dict MeasuredBy(const RuntimeForPython& self, const py::object& available_rps) {
  const runtime::Kp2Measurement s = self.Feedback();
  py::dict record;
  record["angles"] = TupleOf(s.attitude_rad);
  record["rates"] = TupleOf(s.rates_radps);
  record["velocity"] = py::make_tuple(s.north_mps, s.east_mps, s.climb_mps);
  record["body_air"] = TupleOf(s.body_air_mps);
  record["forward"] = s.forward_mps;
  record["front_tilts"] = py::make_tuple(s.front_tilts_deg.left, s.front_tilts_deg.right);
  record["tilt_deg"] = s.tilt_deg;
  record["height"] = s.height_m;
  record["position"] = py::make_tuple(s.north_m, s.east_m);
  record["grounded"] = s.grounded;
  record["wind"] = TupleOf(s.wind_mps);
  record["available_rps"] = available_rps;
  record["bus_v"] = s.bus_v;
  record["qbar"] = s.dynamic_pressure_pa;
  record["rho"] = s.air_density_kgpm3;
  record["thrust"] = TupleOf(s.rotor_thrust_n);
  record["rpm"] = TupleOf(s.rotor_rpm);
  record["drag_torque"] = TupleOf(s.rotor_drag_nm);
  record["aero_force"] = TupleOf(s.aero_force_n);
  record["aero_moment"] = TupleOf(s.aero_moment_nm);
  record["surfaces"] = TupleOf(s.surfaces);
  return record;
}

[[nodiscard]] runtime::Kp2Power PowerFrom(const py::object& battery, const py::object& drives) {
  runtime::Kp2Power power;
  if (py::isinstance<simulation::OriginalBattery>(battery)) {
    power.battery = battery.cast<std::shared_ptr<simulation::OriginalBattery>>();
  } else {
    power.battery = battery.cast<std::shared_ptr<simulation::Battery>>();
  }
  const Items given(drives);
  if (given.Size() != power.drives.size()) throw std::invalid_argument("a KP-2 has a drive for each of its four rotors");
  for (std::size_t i = 0; i < given.Size(); ++i) power.drives[i] = given[i].cast<std::shared_ptr<simulation::ElectricDrive>>();
  return power;
}

}  // namespace

AERODT_PYTHON_BINDING(runtime_vdt_kp2, "flown_kp2", "vdt_electric", "vdt_original_drive", "models_vdt_kp2") {
  module.def("gps_latitude", &runtime::GeodeticLatitudeDeg, py::arg("geocentric"), py::arg("altitude"),
             "Convert the VDT sensor latitude to the geodetic latitude used by Cesium.");

  py::class_<runtime::Kp2Stand>(module, "Kp2Stand", "The aircraft on its wheels after it has settled.")
      .def(py::init([](py::object fdm, const std::array<double, 3>& home, double heading_deg, double clearance_m,
                       const runtime::Kp2Wind& wind, double dt) {
             PythonPlant plant(std::move(fdm));
             return runtime::SettleOnWheels(plant, {.latitude_deg = home[0], .longitude_deg = home[1],
                                                    .ground_elevation_m = home[2], .heading_deg = heading_deg,
                                                    .clearance_m = clearance_m, .wind_mps = wind.base_mps}, dt);
           }), py::arg("fdm"), py::kw_only(), py::arg("home"), py::arg("heading_deg"), py::arg("clearance_m"), py::arg("wind"),
           py::arg("dt"))
      .def_property_readonly("inertia", [](const runtime::Kp2Stand& self) { return TupleOf(self.inertia_kgm2.values); });

  py::class_<RuntimeForPython, runtime::FlownKp2, std::shared_ptr<RuntimeForPython>>(module, "Kp2Runtime",
                                                                                     CollectsCycles<RuntimeForPython>())
      .def(py::init([](py::object fdm, const runtime::Kp2Stand& stand, std::string identifier, bool original, double dt,
                       double reference_shift, std::shared_ptr<aerodt::models::Kp2AircraftModel> model, Json profile,
                       std::shared_ptr<control::Kp2Controller> controller, const py::object& battery, const py::object& drives,
                       const runtime::Kp2Wind& wind, bool ground_effect) {
             runtime::Kp2FlightSetup setup{
                 .identifier = std::move(identifier),
                 .powertrain = original ? runtime::Kp2Powertrain::kKfds : runtime::Kp2Powertrain::kPython,
                 .aircraft = std::move(model),
                 .profile = std::move(profile),
                 .dt_s = dt,
                 .datum_m = stand.datum_m,
                 .reference_shift_chords = reference_shift};
             return std::make_shared<RuntimeForPython>(std::move(setup), stand, std::make_shared<PythonPlant>(std::move(fdm)),
                                                       std::move(controller), PowerFrom(battery, drives), wind, ground_effect);
           }), py::arg("fdm"), py::arg("stand"), py::kw_only(), py::arg("identifier"), py::arg("original"), py::arg("dt"),
           py::arg("reference_shift"), py::arg("model").none(false), py::arg("profile"), py::arg("controller").none(false),
           py::arg("battery"), py::arg("drives"), py::arg("wind"), py::arg("ground_effect"))
      .def("_feedback", &MeasuredBy, py::arg("available_rps"));
}
