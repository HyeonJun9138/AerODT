#include "aerodt/solutions/aam/aircraft_analysis/flight_record.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>
#include <variant>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using engine::runtime::Kp2Observation;
using engine::simulation::OriginalPackTelemetry;
using engine::simulation::PackTelemetry;
using foundation::numeric::Hypot;
using foundation::numeric::RoundToDigits;
using foundation::numeric::SumOf;

namespace {

constexpr double kGravityMps2 = 9.80665;

using Reader = decltype(RecordColumn::read);
using Drive = Kp2Observation::Drive;
using Report = engine::control::ControlReport;

// ---- where the values are ------------------------------------------------------------------------------------------------

[[nodiscard]] Reader Of(double Kp2Observation::*member) {
  return [member](const Kp2Observation& seen, double) { return seen.*member; };
}
[[nodiscard]] Reader OfAir(double Kp2Observation::Aerodynamics::*member) {
  return [member](const Kp2Observation& seen, double) { return seen.aero.*member; };
}
[[nodiscard]] Reader OfWind(double Kp2Observation::Air::*member) {
  return [member](const Kp2Observation& seen, double) { return seen.wind.*member; };
}
[[nodiscard]] Reader OfControl(double Report::*member) {
  return [member](const Kp2Observation& seen, double) { return seen.control.report.*member; };
}
template <std::size_t kParts>
[[nodiscard]] Reader Part(std::array<double, kParts> Kp2Observation::*member, std::size_t index) {
  return [member, index](const Kp2Observation& seen, double) { return (seen.*member)[index]; };
}
[[nodiscard]] Reader Nacelle(models::NacelleValues Kp2Observation::*member, std::size_t side) {
  return [member, side](const Kp2Observation& seen, double) {
    return side == 0 ? (seen.*member).left : (seen.*member).right;
  };
}
[[nodiscard]] Reader OfDrive(std::size_t rotor, double Drive::*member) {
  return [rotor, member](const Kp2Observation& seen, double) { return seen.drives[rotor].*member; };
}
[[nodiscard]] Reader OfMotor(std::size_t rotor, double engine::simulation::DriveTelemetry::*member, double scale = 1.0) {
  return [rotor, member, scale](const Kp2Observation& seen, double) { return seen.drives[rotor].electric.*member * scale; };
}

// One part of a controller output; none while the aircraft waits on its wheels and nothing is asked.
template <typename Read>
[[nodiscard]] Reader Asked(Read read) {
  return [read](const Kp2Observation& seen, double) {
    const auto& allocation = seen.control.report.allocation;
    return allocation ? read(*allocation) : kNoValue;
  };
}

// The KFDS powertrain reports the pack alone: its cells' columns stay empty.
template <typename Read>
[[nodiscard]] Reader OfPack(Read read) {
  return [read](const Kp2Observation& seen, double) {
    return std::visit([&](const auto& pack) { return std::optional<double>(read(pack)).value_or(kNoValue); }, seen.battery);
  };
}
[[nodiscard]] std::optional<double> CutoffOf(const PackTelemetry& pack) { return pack.cutoff_v; }
[[nodiscard]] std::optional<double> CutoffOf(const OriginalPackTelemetry&) { return std::nullopt; }
[[nodiscard]] std::optional<double> TemperatureOf(const PackTelemetry& pack) { return pack.cell_temperature_c; }
[[nodiscard]] std::optional<double> TemperatureOf(const OriginalPackTelemetry&) { return std::nullopt; }

[[nodiscard]] double MarginOf(const Kp2Observation& seen, double) {
  return std::visit([](const auto& pack) {
    const std::optional<double> cell = pack.cell_v, cutoff = CutoffOf(pack);
    return cell && cutoff ? *cell - *cutoff : kNoValue;
  }, seen.battery);
}

[[nodiscard]] double LimitedDrives(const Kp2Observation& seen, double) {
  return static_cast<double>(std::ranges::count_if(seen.drives, [](const Drive& drive) { return drive.electric.limited; }));
}

// ---- the columns ---------------------------------------------------------------------------------------------------------

struct RotorWords {
  std::string number;
  std::string name;
  std::string name_en;
};
const std::array<RotorWords, 4>& Rotors() {
  static const std::array<RotorWords, 4> rotors{{{"1", "M1 앞 오른쪽", "M1 front right"},
                                                 {"2", "M2 뒤 왼쪽", "M2 rear left"},
                                                 {"3", "M3 앞 왼쪽", "M3 front left"},
                                                 {"4", "M4 뒤 오른쪽", "M4 rear right"}}};
  return rotors;
}

class ColumnList {
 public:
  void Add(std::string id, std::string name, std::string name_en, std::string unit, std::string group, int decimals,
           std::string reference, Reader read) {
    columns_.at(count_++) = {std::move(id), std::move(name), std::move(name_en), std::move(unit),
                             std::move(group), decimals, std::move(reference), std::move(read)};
  }
  // The same of each rotor.
  template <typename Read>
  void AddRotors(const std::string& id, const std::string& id_end, const std::string& word, const std::string& word_en,
                 const std::string& unit, const std::string& group, int decimals, const std::string& reference_end, Read read) {
    for (std::size_t rotor = 0; rotor < Rotors().size(); ++rotor) {
      const auto& [number, name, name_en] = Rotors()[rotor];
      const std::string stem = id + number;
      Add(stem + id_end, name + " " + word, name_en + " " + word_en, unit, group, decimals,
          reference_end.empty() ? "" : stem + reference_end, read(rotor));
    }
  }
  [[nodiscard]] std::array<RecordColumn, kRecordColumns> Complete() {
    if (count_ != kRecordColumns) throw std::logic_error("the columns of a flight record were miscounted");
    return std::move(columns_);
  }

 private:
  std::array<RecordColumn, kRecordColumns> columns_;
  std::size_t count_{0};
};

void AddFlight(ColumnList& list) {
  using Seen = Kp2Observation;
  const auto add = [&](const char* id, const char* name, const char* name_en, const char* unit, int decimals,
                       const char* reference, Reader read) {
    list.Add(id, name, name_en, unit, "flight", decimals, reference, std::move(read));
  };
  add("time_s", "시간", "Time", "s", 2, "", Of(&Seen::time_s));
  add("altitude_m", "고도", "Altitude", "m", 2, "altitude_ref_m", Of(&Seen::altitude_m));
  add("altitude_ref_m", "고도 지령", "Altitude target", "m", 2, "", [](const Seen&, double height_ref_m) { return height_ref_m; });
  add("airspeed_mps", "대기속도", "Airspeed", "m/s", 2, "speed_ref_mps", OfAir(&Seen::Aerodynamics::airspeed_mps));
  add("speed_ref_mps", "속도 지령", "Speed target", "m/s", 2, "", OfControl(&Report::speed_mps));
  add("groundspeed_mps", "지상속도", "Ground speed", "m/s", 2, "",
      [](const Seen& seen, double) { return Hypot(seen.north_mps, seen.east_mps); });
  add("north_mps", "북쪽 속도", "North velocity", "m/s", 2, "", Of(&Seen::north_mps));
  add("east_mps", "동쪽 속도", "East velocity", "m/s", 2, "", Of(&Seen::east_mps));
  add("climb_mps", "수직속도", "Vertical speed", "m/s", 3, "climb_ref_mps", Of(&Seen::climb_mps));
  add("climb_ref_mps", "수직속도 지령", "Vertical speed target", "m/s", 3, "", OfControl(&Report::climb_mps));
  add("roll_deg", "롤", "Roll", "°", 3, "roll_ref_deg", Of(&Seen::roll_deg));
  add("roll_ref_deg", "롤 지령", "Roll target", "°", 3, "", OfControl(&Report::roll_deg));
  add("pitch_deg", "피치", "Pitch", "°", 3, "pitch_ref_deg", Of(&Seen::pitch_deg));
  add("pitch_ref_deg", "피치 지령", "Pitch target", "°", 3, "", OfControl(&Report::pitch_deg));
  add("heading_deg", "방위", "Heading", "°", 2, "heading_ref_deg", Of(&Seen::heading_deg));
  add("heading_ref_deg", "방위 지령", "Heading target", "°", 2, "", OfControl(&Report::heading_deg));
  add("p_dps", "롤 각속도 p", "Roll rate p", "°/s", 3, "", Part(&Seen::rates_deg_s, 0));
  add("q_dps", "피치 각속도 q", "Pitch rate q", "°/s", 3, "", Part(&Seen::rates_deg_s, 1));
  add("r_dps", "요 각속도 r", "Yaw rate r", "°/s", 3, "", Part(&Seen::rates_deg_s, 2));
  add("load_factor", "하중배수 nz", "Load factor nz", "g", 3, "",
      [](const Seen& seen, double) { return -seen.imu.specific_force_mps2[2] / kGravityMps2; });
  add("north_m", "북쪽 위치", "North", "m", 1, "", Of(&Seen::north_m));
  add("east_m", "동쪽 위치", "East", "m", 1, "", Of(&Seen::east_m));
  add("track_m", "비행 거리", "Distance flown", "m", 1, "", {});
}

void AddControl(ColumnList& list) {
  using Seen = Kp2Observation;
  const auto add = [&](const char* id, const char* name, const char* name_en, int decimals, const char* reference, Reader read) {
    list.Add(id, name, name_en, "°", "control", decimals, reference, std::move(read));
  };
  add("tilt_left_deg", "왼쪽 나셀 틸트", "Left nacelle tilt", 2, "tilt_left_cmd_deg", Nacelle(&Seen::tilt_from_vertical_deg, 0));
  add("tilt_right_deg", "오른쪽 나셀 틸트", "Right nacelle tilt", 2, "tilt_right_cmd_deg",
      Nacelle(&Seen::tilt_from_vertical_deg, 1));
  add("tilt_ref_deg", "공통 틸트 지령", "Collective tilt target", 2, "",
      [](const Seen& seen, double) { return seen.control.report.tilt.tilt_deg; });
  add("aileron_deg", "에일러론", "Aileron", 3, "aileron_cmd_deg", Part(&Seen::surface_deg, 0));
  add("aileron_cmd_deg", "에일러론 지령", "Aileron target", 3, "", Part(&Seen::surface_command_deg, 0));
  add("ruddervator_left_deg", "왼쪽 러더베이터", "Left ruddervator", 3, "ruddervator_left_cmd_deg", Part(&Seen::surface_deg, 1));
  add("ruddervator_left_cmd_deg", "왼쪽 러더베이터 지령", "Left ruddervator target", 3, "", Part(&Seen::surface_command_deg, 1));
  add("ruddervator_right_deg", "오른쪽 러더베이터", "Right ruddervator", 3, "ruddervator_right_cmd_deg",
      Part(&Seen::surface_deg, 2));
  add("ruddervator_right_cmd_deg", "오른쪽 러더베이터 지령", "Right ruddervator target", 3, "",
      Part(&Seen::surface_command_deg, 2));
}

// What the control law asks of the actuators, and what each drive is then sent.
void AddOutputs(ColumnList& list) {
  using Allocation = Report::Allocation;
  const auto add = [&](const char* id, const char* name, const char* name_en, const char* unit, int decimals, Reader read) {
    list.Add(id, name, name_en, unit, "output", decimals, "", std::move(read));
  };
  add("allocation_residual", "힘 배분 잔차", "Allocation residual", "", 4, OfControl(&Report::residual));
  add("roll_moment_cmd_nm", "롤 모멘트 지령", "Roll moment command", "N·m", 2,
      Asked([](const Allocation& asked) { return asked.torque_nm.x; }));
  add("pitch_moment_cmd_nm", "피치 모멘트 지령", "Pitch moment command", "N·m", 2,
      Asked([](const Allocation& asked) { return asked.torque_nm.y; }));
  add("yaw_moment_cmd_nm", "요 모멘트 지령", "Yaw moment command", "N·m", 2,
      Asked([](const Allocation& asked) { return asked.torque_nm.z; }));
  add("forward_force_cmd_n", "전진 힘 지령", "Forward force command", "N", 1,
      Asked([](const Allocation& asked) { return asked.force_n.x; }));
  add("side_force_cmd_n", "옆 힘 지령", "Side force command", "N", 1,
      Asked([](const Allocation& asked) { return asked.force_n.y; }));
  add("up_force_cmd_n", "위쪽 힘 지령", "Upward force command", "N", 1,
      Asked([](const Allocation& asked) { return asked.force_n.z * -1.0; }));
  list.AddRotors("rotor_cmd_", "_pct", "로터 지령", "rotor command", "%", "output", 1, "", [](std::size_t rotor) {
    return Asked([rotor](const Allocation& asked) { return asked.rotor_fraction[rotor] * 100.0; });
  });
  list.AddRotors("duty_", "_pct", "PWM 듀티", "PWM duty", "%", "output", 1, "", [](std::size_t rotor) {
    return OfMotor(rotor, &engine::simulation::DriveTelemetry::duty, 100.0);
  });
}

void AddAerodynamics(ColumnList& list) {
  using Air = Kp2Observation::Aerodynamics;
  const auto add = [&](const char* id, const char* name, const char* name_en, const char* unit, int decimals,
                       const char* reference, Reader read) {
    list.Add(id, name, name_en, unit, "aero", decimals, reference, std::move(read));
  };
  add("alpha_deg", "받음각 α", "Angle of attack α", "°", 3, "", OfAir(&Air::alpha_deg));
  add("beta_deg", "옆미끄럼각 β", "Sideslip β", "°", 3, "sideslip_ref_deg", OfAir(&Air::beta_deg));
  add("sideslip_ref_deg", "옆미끄럼각 지령", "Sideslip target", "°", 3, "",
      [](const Kp2Observation& seen, double) { return seen.control.report.sideslip_deg.value_or(kNoValue); });
  add("qbar_pa", "동압", "Dynamic pressure", "Pa", 1, "", OfAir(&Air::dynamic_pressure_pa));
  add("lift_n", "양력", "Lift", "N", 0, "", OfAir(&Air::lift_n));
  add("drag_n", "항력", "Drag", "N", 0, "", OfAir(&Air::drag_n));
  add("wing_load", "날개 하중 분담", "Wing load share", "", 3, "", {});
}

void AddDrives(ColumnList& list) {
  using Motor = engine::simulation::DriveTelemetry;
  const auto of_drive = [](double Drive::*member) { return [member](std::size_t rotor) { return OfDrive(rotor, member); }; };
  const auto of_motor = [](double Motor::*member) { return [member](std::size_t rotor) { return OfMotor(rotor, member); }; };
  const auto rotors = [&](const char* id, const char* id_end, const char* word, const char* word_en, const char* unit,
                          int decimals, const char* reference_end, const auto& read) {
    list.AddRotors(id, id_end, word, word_en, unit, "drive", decimals, reference_end, read);
  };
  rotors("thrust_", "_n", "추력", "thrust", "N", 1, "_cmd_n", of_drive(&Drive::thrust_n));
  rotors("thrust_", "_cmd_n", "추력 지령", "thrust command", "N", 1, "", of_motor(&Motor::target_thrust_n));
  rotors("rpm_", "", "회전수", "speed", "rpm", 0, "_cmd", of_drive(&Drive::rpm));
  rotors("rpm_", "_cmd", "회전수 지령", "speed command", "rpm", 0, "", of_motor(&Motor::target_rpm));
  rotors("motor_current_", "_a", "모터 전류", "motor current", "A", 1, "", of_motor(&Motor::current_a));

  const auto add = [&](const char* id, const char* name, const char* name_en, const char* unit, int decimals, Reader read) {
    list.Add(id, name, name_en, unit, "drive", decimals, "", std::move(read));
  };
  add("thrust_total_n", "총 추력", "Total thrust", "N", 0, [](const Kp2Observation& seen, double) {
    return SumOf(seen.drives, [](const Drive& drive) { return drive.thrust_n; });
  });
  add("blade_deg", "블레이드 피치각", "Blade pitch", "°", 2, OfDrive(0, &Drive::blade_deg));
  add("power_kw", "배터리 출력", "Battery power", "kW", 3, [](const Kp2Observation& seen, double) {
    return std::visit([](const auto& pack) { return std::optional<double>(pack.power_w).value_or(kNoValue) / 1000; },
                      seen.battery);
  });
  add("current_a", "배터리 전류", "Battery current", "A", 1, OfPack([](const auto& pack) { return pack.current_a; }));
  add("voltage_v", "배터리 전압", "Battery voltage", "V", 2, OfPack([](const auto& pack) { return pack.voltage_v; }));
  add("cell_v", "셀 전압", "Cell voltage", "V", 3, OfPack([](const auto& pack) { return pack.cell_v; }));
  add("cell_ocv_v", "셀 개방 전압", "Cell open-circuit voltage", "V", 3, OfPack([](const auto& pack) { return pack.cell_ocv_v; }));
  add("cell_margin_v", "차단 전압까지 여유", "Margin to cutoff", "V", 3, MarginOf);
  add("cell_temperature_c", "셀 온도", "Cell temperature", "°C", 1, OfPack([](const auto& pack) { return TemperatureOf(pack); }));
  add("soc_pct", "충전율", "State of charge", "%", 3, OfPack([](const auto& pack) { return pack.soc_pct; }));
  add("drives_limited", "한계에 닿은 구동기 수", "Drives at a limit", "", 0, LimitedDrives);
}

void AddWind(ColumnList& list) {
  using Air = Kp2Observation::Air;
  list.Add("wind_speed_mps", "풍속", "Wind speed", "m/s", "wind", 2, "", OfWind(&Air::speed_mps));
  list.Add("wind_from_deg", "풍향", "Wind from", "°", "wind", 1, "", OfWind(&Air::from_deg));
  list.Add("wind_up_mps", "상승풍", "Updraught", "m/s", "wind", 2, "",
           [](const Kp2Observation& seen, double) { return -seen.wind.ned_mps[2]; });
}

// Added after the first records were stored.
void AddLater(ColumnList& list) {
  using Seen = Kp2Observation;
  for (std::size_t side = 0; side < 2; ++side) {
    const std::string id = side == 0 ? "left" : "right", name = side == 0 ? "왼쪽" : "오른쪽", title = side == 0 ? "Left" : "Right";
    list.Add("tilt_" + id + "_cmd_deg", name + " 나셀 지령", title + " nacelle target", "°", "control", 2, "",
             Nacelle(&Seen::tilt_target_from_vertical_deg, side));
    list.Add("tilt_" + id + "_rate_dps", name + " 나셀 각속도", title + " nacelle rate", "°/s", "control", 3, "",
             Nacelle(&Seen::tilt_rate_deg_s, side));
  }
  list.AddRotors("axial_inflow_", "_mps", "축 방향 유입속도", "axial inflow", "m/s", "drive", 3, "",
                 [](std::size_t rotor) { return OfDrive(rotor, &Drive::axial_inflow_mps); });
  list.Add("discharge_limit_w", "전지 가용 출력", "Pack power limit", "W", "drive", 1, "",
           [](const Seen& seen, double) { return seen.discharge_limit_w.value_or(kNoValue); });
  for (std::size_t rotor = 0; rotor < Rotors().size(); ++rotor) {
    const auto& [number, name, name_en] = Rotors()[rotor];
    list.Add("hub_agl_" + number + "_m", name + " 지면 높이", name_en + " hub height", "m", "drive", 3, "",
             OfDrive(rotor, &Drive::hub_agl_m));
    list.Add("ground_force_" + number + "_n", name + " 지면효과 추가 추력", name_en + " ground effect increment", "N", "drive", 3,
             "", OfDrive(rotor, &Drive::ground_force_n));
  }
}

}  // namespace

const std::array<RecordColumn, kRecordColumns>& RecordColumns() {
  static const std::array<RecordColumn, kRecordColumns> columns = [] {
    ColumnList list;
    AddFlight(list);
    AddControl(list);
    AddOutputs(list);
    AddAerodynamics(list);
    AddDrives(list);
    AddWind(list);
    AddLater(list);
    return list.Complete();
  }();
  return columns;
}

std::size_t ColumnNamed(std::string_view id) {
  const auto& columns = RecordColumns();
  const auto found = std::ranges::find(columns, id, &RecordColumn::id);
  if (found == columns.end()) throw std::out_of_range("a flight record has no column " + std::string(id));
  return static_cast<std::size_t>(found - columns.begin());
}

// ---- the record ---------------------------------------------------------------------------------------------------------

std::optional<std::string> LastFlightStage(std::span<const StageSpan> stages) {
  for (std::size_t at = stages.size(); at-- > 0;) {
    if (stages[at].id != "failed" && stages[at].id != "complete") return stages[at].id;
  }
  return std::nullopt;
}

void FlightRecord::Sample(std::string_view stage, const Kp2Observation& seen, std::optional<double> height_ref_m) {
  static const std::size_t kTrack = ColumnNamed("track_m"), kWingLoad = ColumnNamed("wing_load");
  const double now = seen.time_s;
  const std::array<double, 2> position{seen.north_m, seen.east_m};
  if (last_position_) track_m_ += Hypot(position[0] - (*last_position_)[0], position[1] - (*last_position_)[1]);
  last_position_ = position;
  const bool changed = stages.empty() || stages.back().id != stage;
  if (changed) {
    if (!stages.empty()) stages.back().end_s = now;
    stages.push_back({std::string(stage), now, now});
  }
  stages.back().end_s = now;
  if (!changed && now + 1e-9 < next_s) return;
  if (!rows_.empty() && rows_.back()[0] == RoundToDigits(now, 2)) return;
  next_s = now + interval_s_;
  Row& row = rows_.emplace_back();
  const auto& columns = RecordColumns();
  for (std::size_t at = 0; at < kRecordColumns; ++at) {
    double value = kNoValue;
    if (at == kTrack) {
      value = track_m_;
    } else if (at == kWingLoad) {
      value = seen.aero.lift_n / (mass_kg_ * kGravityMps2);
    } else {
      value = columns[at].read(seen, height_ref_m.value_or(kNoValue));
    }
    row[at] = std::isnan(value) ? kNoValue : RoundToDigits(value, columns[at].decimals);
  }
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
