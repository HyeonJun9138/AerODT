#pragma once

// Governor and readouts for the DTHub binary's own electrical integrator.
//
// That plant integrates pack, inverters and motors itself. What is left here is the speed loop that sets the duty of each
// inverter, and reading what the plant says of its electrics.

#include <cstddef>
#include <memory>
#include <optional>
#include <string>

#include "aerodt/engine/simulation/vdt_electric.hpp"

namespace aerodt::engine::simulation {

// The numbers a plant publishes, each under a name such as "propulsion/battery/voltage".
class PropertySource {
 public:
  virtual ~PropertySource() = default;
  [[nodiscard]] virtual double Read(const std::string& name) const = 0;
};

// What is shown and recorded of the plant's pack. A number the plant has not worked out yet is left out.
struct OriginalPackTelemetry {
  std::optional<double> voltage_v;
  std::optional<double> cell_v;
  std::optional<double> cell_ocv_v;
  std::optional<double> current_a;
  std::optional<double> cell_current_a;
  std::optional<double> module_v;
  std::optional<double> pack_v;
  std::optional<double> power_w;
  std::optional<double> loss_w;
  std::optional<double> electrochemical_w;
  std::optional<double> efficiency;
  double soc_pct{};
  double energy_wh{};  // delivered since the start
  bool enabled{};

  void WriteTo(foundation::records::RecordWriter& record) const;
};

class OriginalBattery {
 public:
  explicit OriginalBattery(std::shared_ptr<const PropertySource> plant);

  // Reads the pack after a step of the plant.
  void Advance(double dt_s);

  [[nodiscard]] double VoltageV() const { return voltage_v_; }
  [[nodiscard]] double Charge() const { return charge_; }  // 0 empty, 1 full
  [[nodiscard]] bool Enabled() const { return enabled_; }
  [[nodiscard]] OriginalPackTelemetry Telemetry() const;

 private:
  [[nodiscard]] double Read(const char* name) const;

  std::shared_ptr<const PropertySource> plant_;
  double voltage_v_{};
  double charge_{};
  bool enabled_{};
  double energy_wh_{};
};

// What the governor needs to know of an inverter besides the numbers of its drive.
struct OriginalInverter {
  double nominal_v{};  // that a duty of 1 stands for
  bool is_esc{};       // an electronic speed controller, not an averaged inverter
};

class OriginalDrive final : public ElectricDrive {
 public:
  // The drive of the rotor `index` of an aircraft, 0 to 3.
  OriginalDrive(std::shared_ptr<const models::Kp2AircraftModel> aircraft, const DriveDefinition& definition,
                const OriginalInverter& inverter, std::shared_ptr<const PropertySource> plant, std::size_t index);

  // Answers the duty. The voltage of the bus is the plant's own affair.
  double Advance(double propeller_rpm, double load_w, double bus_v, double dt_s) override;
  [[nodiscard]] DriveTelemetry Telemetry() const override;

  // Where the plant keeps the numbers of this inverter: "propulsion/inverter[1]/".
  [[nodiscard]] const std::string& InverterPath() const { return inverter_path_; }
  [[nodiscard]] bool IsEsc() const { return inverter_.is_esc; }

 private:
  OriginalInverter inverter_;
  std::shared_ptr<const PropertySource> plant_;
  std::string motor_path_;
  std::string inverter_path_;
};

// The names of `DriveTelemetry::WriteTo` in the order in which the flights of this plant have always recorded them.
void WriteOriginalDrive(foundation::records::RecordWriter& record, const DriveTelemetry& drive);

}  // namespace aerodt::engine::simulation
