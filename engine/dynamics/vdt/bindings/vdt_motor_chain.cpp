// The parts of a rotor's drive one by one and the whole chain, for the comparison with the delivery. Flights do not
// use this module.

#include "aerodt/engine/dynamics/vdt/vdt_motor_chain.hpp"

#include <filesystem>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <variant>

#include "aerodt/communication/python/binding.hpp"
#include "as_dict.hpp"

namespace vdt = aerodt::engine::dynamics::vdt;

namespace {

using Database = std::shared_ptr<const vdt::DriveDatabase>;

[[nodiscard]] std::filesystem::path PathOf(const std::string& utf8) { return std::u8string(utf8.begin(), utf8.end()); }

// pybind11 would take the bare variant for a choice between two Python types.
struct Channel {
  vdt::MotorChannel chain;

  void SetTimeStep(double seconds) {
    std::visit([&](auto& kind) { kind.SetTimeStep(seconds); }, chain);
  }
  void Initialize(double speed_rpm, double current_a, double angle_rad, double converter_current_a) {
    std::visit([&](auto& kind) { kind.Initialize({speed_rpm, current_a, angle_rad, converter_current_a}); }, chain);
  }
  void SetControl(double throttle, double pitch_deg) {
    std::visit([&](auto& kind) { kind.SetControl(throttle, pitch_deg); }, chain);
  }
  void Run(double inflow_mps, std::optional<double> bus_voltage_v, double air_density_kg_m3) {
    if (auto* const pmsm = std::get_if<vdt::PmsmChannel>(&chain)) return pmsm->Run(inflow_mps, air_density_kg_m3);
    std::get<vdt::BldcChannel>(chain).Run(inflow_mps, bus_voltage_v, air_density_kg_m3);
  }
  [[nodiscard]] py::dict Readings() const {
    py::dict result;
    std::visit([&](const auto& kind) {
      kind.ForEachReading([&](std::string_view part, std::string_view name, const auto& value) {
        result[py::str(std::string(part) + "_" + std::string(name))] = value;
      });
    }, chain);
    return result;
  }
};

}  // namespace

AERODT_PYTHON_BINDING(vdt_motor_chain) {
  py::class_<vdt::DriveDatabase, std::shared_ptr<vdt::DriveDatabase>>(module, "DriveDatabase")
      .def_static("read", [](const std::string& folder, const std::string& motor, const std::string& inverter,
                             const std::string& propeller) {
        return std::make_shared<vdt::DriveDatabase>(vdt::DriveDatabase::Read(PathOf(folder), motor, inverter, propeller));
      }, py::arg("folder"), py::arg("motor"), py::arg("inverter"), py::arg("propeller"))
      .def_property_readonly("pmsm", [](const vdt::DriveDatabase& data) { return data.kind == vdt::MotorKind::kPmsm; });

  py::class_<vdt::Propeller>(module, "Propeller")
      .def(py::init([](const Database& data) {
        return vdt::Propeller(data->propeller, data->thrust_coefficient, data->power_coefficient);
      }), py::arg("database"))
      .def("run", [](const vdt::Propeller& propeller, double speed_rpm, double inflow_mps, double pitch_deg, double density) {
        return vdt::AsDict(propeller.Run(speed_rpm, inflow_mps, pitch_deg, density));
      }, py::arg("speed_rpm"), py::arg("inflow_mps"), py::arg("pitch_deg"), py::arg("air_density_kg_m3"));

  module.def("convert", [](const Database& data, double input_v, double output_v, double current_a) {
    return vdt::AsDict(vdt::Convert(vdt::ConverterParameters::FromTable(data->converter), input_v, output_v, current_a));
  }, py::arg("database"), py::arg("input_voltage_v"), py::arg("output_voltage_v"), py::arg("current_a"));
  module.def("invert", [](const Database& data, double throttle, double supply_v, double current_a) {
    return vdt::AsDict(vdt::Invert(vdt::InverterParameters::FromTable(data->inverter), throttle, supply_v, current_a));
  }, py::arg("database"), py::arg("throttle"), py::arg("supply_voltage_v"), py::arg("motor_current_a"));

  py::class_<vdt::PmsmMotor>(module, "PmsmMotor")
      .def(py::init([](const Database& data) { return vdt::PmsmMotor(vdt::PmsmParameters::FromTable(data->motor)); }),
           py::arg("database"))
      .def("set_time_step", &vdt::PmsmMotor::SetTimeStep, py::arg("seconds"))
      .def("set_state", &vdt::PmsmMotor::SetState, py::arg("current_a"), py::arg("speed_rad_s"), py::arg("angle_rad"))
      .def("run_electrical", &vdt::PmsmMotor::RunElectrical, py::arg("voltage_v"), py::arg("back_emf_factor") = 1.0,
           py::arg("current_limit_a") = py::none())
      .def("run_mechanical", &vdt::PmsmMotor::RunMechanical, py::arg("load_torque_nm"), py::arg("propeller_inertia_kg_m2"),
           py::arg("gear_ratio") = 1.0)
      .def("readings", [](const vdt::PmsmMotor& motor) { return vdt::AsDict(motor.Readings()); });

  py::class_<vdt::BldcMotor>(module, "BldcMotor")
      .def(py::init([](const Database& data) { return vdt::BldcMotor(vdt::BldcParameters::FromTable(data->motor)); }),
           py::arg("database"))
      .def("set_time_step", &vdt::BldcMotor::SetTimeStep, py::arg("seconds"))
      .def("initialize", &vdt::BldcMotor::Initialize, py::arg("current_a") = 0.0, py::arg("speed_rad_s") = 0.0)
      .def("run", &vdt::BldcMotor::Run, py::arg("voltage_v"))
      .def("accelerate", &vdt::BldcMotor::Accelerate, py::arg("change_rad_s"))
      .def("readings", [](const vdt::BldcMotor& motor) { return vdt::AsDict(motor.Readings()); });

  py::class_<vdt::SpeedController>(module, "SpeedController")
      .def(py::init([](const Database& data) {
        return vdt::SpeedController(vdt::SpeedControllerParameters::FromTable(data->inverter));
      }), py::arg("database"))
      .def("set_time_step", &vdt::SpeedController::SetTimeStep, py::arg("seconds"))
      .def("initialize", &vdt::SpeedController::Initialize)
      .def("set_current", &vdt::SpeedController::SetCurrent, py::arg("motor_current_a"))
      .def("run", &vdt::SpeedController::Run, py::arg("throttle"), py::arg("bus_voltage_v") = py::none())
      .def("readings", [](const vdt::SpeedController& controller) { return vdt::AsDict(controller.Readings()); });

  py::class_<vdt::Battery>(module, "Battery")
      .def(py::init([](const std::string& folder) { return vdt::Battery(vdt::BatteryDatabase::Read(PathOf(folder))); }),
           py::arg("folder"))
      .def("set_time_step", &vdt::Battery::SetTimeStep, py::arg("seconds"))
      .def("initialize", &vdt::Battery::Initialize, py::arg("charge") = py::none())
      .def("run", [](vdt::Battery& battery, double current_a, double ambient_c, double density, double viscosity) {
        battery.Run(current_a, ambient_c, {.density_kg_m3 = density, .kinematic_viscosity_m2_s = viscosity});
      }, py::arg("current_a"), py::arg("ambient_c") = 20.0, py::arg("density_kg_m3") = vdt::CoolingAir::kDensity,
         py::arg("kinematic_viscosity_m2_s") = vdt::CoolingAir::kKinematicViscosity)
      .def_property("charge", &vdt::Battery::Charge, &vdt::Battery::SetCharge)
      .def("readings", [](const vdt::Battery& battery) { return vdt::AsDict(battery.Readings()); });

  py::class_<Channel>(module, "MotorChannel")
      .def(py::init([](Database data, double time_step_s) { return Channel{vdt::MakeChannel(std::move(data), time_step_s)}; }),
           py::arg("database"), py::arg("time_step_s"))
      .def("set_time_step", &Channel::SetTimeStep, py::arg("seconds"))
      .def("initialize", &Channel::Initialize, py::arg("speed_rpm") = 0.0, py::arg("current_a") = 0.0,
           py::arg("angle_rad") = 0.0, py::arg("converter_current_a") = 0.0)
      .def("set_control", &Channel::SetControl, py::arg("throttle"), py::arg("pitch_deg") = 0.0)
      .def("run", &Channel::Run, py::arg("inflow_mps") = 0.0, py::arg("bus_voltage_v") = py::none(),
           py::arg("air_density_kg_m3") = vdt::kSeaLevelAirDensity)
      .def("run_from_bus", [](Channel& channel, double bus_voltage_v, double inflow_mps, double pitch_deg, double density,
                              double back_emf_factor, bool cap_voltage) {
        std::get<vdt::PmsmChannel>(channel.chain).RunFromBus(bus_voltage_v, inflow_mps, pitch_deg, density, back_emf_factor,
                                                             cap_voltage);
      }, py::arg("bus_voltage_v"), py::arg("inflow_mps"), py::arg("pitch_deg"), py::arg("air_density_kg_m3"),
         py::arg("back_emf_factor") = 1.0, py::arg("cap_voltage") = true)
      .def("readings", &Channel::Readings);
}
