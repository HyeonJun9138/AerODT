#include "aerodt/engine/simulation/vdt_original_drive.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/drive_telemetry.hpp"

namespace simulation = aerodt::engine::simulation;
namespace models = aerodt::models;
using aerodt::communication::python::OriginalDriveRecord;
using aerodt::communication::python::ToRecord;
using simulation::OriginalBattery;
using simulation::OriginalDrive;

namespace {

// The plant of the binary: its Python object answers `plant[name]`. It knows neither pack nor drives, so there is no circle the
// garbage collector would have to find.
class PythonProperties final : public simulation::PropertySource {
 public:
  explicit PythonProperties(py::object plant) : plant_(std::move(plant)) {}
  [[nodiscard]] double Read(const std::string& name) const override { return py::float_(plant_[py::str(name)]); }

 private:
  py::object plant_;
};

}  // namespace

AERODT_PYTHON_BINDING(vdt_original_drive, "vdt_electric") {
  py::class_<OriginalBattery, std::shared_ptr<OriginalBattery>>(module, "OriginalBattery")
      .def(py::init([](py::object fdm) { return OriginalBattery(std::make_shared<PythonProperties>(std::move(fdm))); }), py::arg("fdm"))
      .def("advance", [](OriginalBattery& battery, const py::object& /*unused_current*/, double dt, const py::object& /*unused_temperature*/) {
        battery.Advance(dt);
      }, py::arg("unused_current"), py::arg("dt"), py::arg("unused_temperature"))
      .def("telemetry", [](const OriginalBattery& battery) { return ToRecord(battery.Telemetry()); })
      .def_property_readonly("voltage", &OriginalBattery::VoltageV)
      .def_property_readonly("soc", &OriginalBattery::Charge)
      .def_property_readonly("enabled", &OriginalBattery::Enabled);

  py::class_<OriginalDrive, simulation::ElectricDrive, std::shared_ptr<OriginalDrive>>(module, "OriginalDrive")
      .def(py::init([](std::shared_ptr<models::Kp2AircraftModel> model, const simulation::DriveDefinition& definition, double nominal_voltage,
                       bool is_esc, py::object fdm, std::size_t index) {
             return std::make_shared<OriginalDrive>(std::move(model), definition,
                                                    simulation::OriginalInverter{.nominal_v = nominal_voltage, .is_esc = is_esc},
                                                    std::make_shared<PythonProperties>(std::move(fdm)), index);
           }), py::arg("model").none(false), py::arg("definition"), py::kw_only(), py::arg("nominal_voltage"), py::arg("is_esc"),
           py::arg("fdm"), py::arg("index"))
      .def("telemetry", [](const OriginalDrive& drive) { return OriginalDriveRecord(drive.Telemetry()); })
      .def_property_readonly("inverter", &OriginalDrive::InverterPath)
      .def_property_readonly("is_esc", &OriginalDrive::IsEsc);
}
