#include <algorithm>
#include <cmath>
#include <iterator>
#include <map>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/flight_record.hpp"

// The figures of a flight, from the samples of its record.

namespace aerodt::solutions::aam::aircraft_analysis {

using foundation::numeric::CompensatedSum;
using foundation::numeric::RoundToDigits;
using foundation::numeric::SumOf;
using foundation::records::Json;

namespace {

using Row = FlightRecord::Row;
using Rows = std::vector<const Row*>;
using Value = std::optional<double>;

constexpr double kAirborneM = 0.3;
constexpr double kMovingMps = 10.0;  // the airspeed from which the flow angles mean something

[[nodiscard]] std::vector<MetricField> Fields() {
  std::vector<MetricField> fields{
      {"flight_time_s", "비행 시간", "Flight time", "s", 1, "total"},
      {"distance_km", "비행 거리", "Distance", "km", 2, "total"},
      {"energy_kwh", "소모 에너지", "Energy used", "kWh", 2, "total"},
      {"soc_used_pct", "충전율 감소", "Charge used", "%", 1, "total"},
      {"peak_power_kw", "최대 출력", "Peak power", "kW", 0, "total"},
      {"pad_error_m", "착륙 위치 오차", "Landing position error", "m", 2, "total"},
      {"building_clearance_m", "건물 최소 이격", "Least clearance over buildings", "m", 1, "total"},
      {"pad_overshoot_m", "패드 지나침", "Run past the pad", "m", 1, "total"}};
  for (const auto& [group, name, name_en] : {std::array<std::string, 3>{"conversion", "천이", "Conversion"},
                                             std::array<std::string, 3>{"reconversion", "복귀 천이", "Reconversion"}}) {
    const auto add = [&](const char* id, const char* word, const char* word_en, const char* unit, int decimals) {
      fields.push_back({group + id, name + word, name_en + word_en, unit, decimals, group});
    };
    add("_time_s", " 시간", " time", "s", 1);
    add("_distance_m", " 거리", " distance", "m", 0);
    add("_height_error_m", " 중 고도 오차 최대", " height error, most", "m", 2);
    add("_height_change_m", " 중 고도 변화", " height change", "m", 1);
    add("_pitch_max_deg", " 중 피치 최대", " pitch, highest", "°", 1);
    add("_pitch_min_deg", " 중 피치 최소", " pitch, lowest", "°", 1);
    add("_alpha_max_deg", " 중 받음각 최대", " angle of attack, highest", "°", 1);
    add("_alpha_min_deg", " 중 받음각 최소", " angle of attack, lowest", "°", 1);
  }
  const MetricField others[]{
      {"cruise_time_s", "순항 시간", "Cruise time", "s", 1, "cruise"},
      {"cruise_speed_mps", "순항 평균 속도", "Cruise speed, mean", "m/s", 2, "cruise"},
      {"cruise_speed_error_mps", "순항 속도 오차 RMS", "Cruise speed error, RMS", "m/s", 2, "cruise"},
      {"cruise_height_error_m", "순항 고도 오차 RMS", "Cruise height error, RMS", "m", 2, "cruise"},
      {"cruise_altitude_max_m", "최고 고도", "Highest altitude", "m", 1, "cruise"},
      {"alpha_max_deg", "받음각 최대", "Angle of attack, highest", "°", 1, "envelope"},
      {"alpha_min_deg", "받음각 최소", "Angle of attack, lowest", "°", 1, "envelope"},
      {"beta_max_deg", "옆미끄럼각 최대 크기", "Sideslip, largest", "°", 1, "envelope"},
      {"roll_max_deg", "롤 최대 크기", "Roll, largest", "°", 1, "envelope"},
      {"load_max_g", "하중배수 최대", "Load factor, highest", "g", 2, "envelope"},
      {"load_min_g", "하중배수 최소", "Load factor, lowest", "g", 2, "envelope"},
      {"limited_share_pct", "구동기 한계 시간 비율", "Time at a drive limit", "%", 1, "envelope"},
      {"required_ah", "예비량 포함 필요 전하량", "Charge required with reserve", "Ah", 2, "total"},
      {"available_ah", "출발 가능 전하량", "Charge available at departure", "Ah", 2, "total"},
      {"parked_pad_error_m", "정차 위치 오차", "Parked position error", "m", 3, "total"},
      {"landing_reserve_w", "절전 하강 시 가용 출력", "Power available at reserve descent", "W", 1, "total"},
      {"landing_settled_s", "절전 하강 전 연속 안정 시간", "Stable time before reserve descent", "s", 2, "total"}};
  fields.insert(fields.end(), std::begin(others), std::end(others));
  return fields;
}

// ---- over a part of the samples -----------------------------------------------------------------------------------------

[[nodiscard]] std::vector<double> Column(const Rows& rows, std::string_view id) {
  const std::size_t at = ColumnNamed(id);
  std::vector<double> values;
  for (const Row* const row : rows) {
    if (!std::isnan((*row)[at])) values.push_back((*row)[at]);
  }
  return values;
}

[[nodiscard]] std::vector<double> Deviations(const Rows& rows, std::string_view id, std::string_view reference) {
  const std::size_t at = ColumnNamed(id), wanted = ColumnNamed(reference);
  std::vector<double> values;
  for (const Row* const row : rows) {
    if (!std::isnan((*row)[at]) && !std::isnan((*row)[wanted])) values.push_back((*row)[at] - (*row)[wanted]);
  }
  return values;
}

[[nodiscard]] Value Highest(const std::vector<double>& values) {
  if (values.empty()) return std::nullopt;
  return std::ranges::max(values);
}
[[nodiscard]] Value Lowest(const std::vector<double>& values) {
  if (values.empty()) return std::nullopt;
  return std::ranges::min(values);
}
// The largest without its sign.
[[nodiscard]] Value Largest(const std::vector<double>& values) {
  if (values.empty()) return std::nullopt;
  double largest = 0.0;
  for (const double value : values) largest = std::max(largest, std::fabs(value));
  return largest;
}
// How far it went from its first to its last.
[[nodiscard]] Value Gain(const std::vector<double>& values) {
  if (values.empty()) return std::nullopt;
  return values.back() - values.front();
}
[[nodiscard]] Value RootMeanSquare(const std::vector<double>& values) {
  if (values.empty()) return std::nullopt;
  return std::sqrt(SumOf(values, [](double value) { return value * value; }) / static_cast<double>(values.size()));
}
[[nodiscard]] Value Mean(const std::vector<double>& values) {
  if (values.empty()) return std::nullopt;
  return foundation::numeric::Sum(values) / static_cast<double>(values.size());
}

[[nodiscard]] Rows Moving(const Rows& rows) {
  const std::size_t airspeed = ColumnNamed("airspeed_mps");
  Rows moving;
  std::ranges::copy_if(rows, std::back_inserter(moving), [&](const Row* row) { return (*row)[airspeed] >= kMovingMps; });
  return moving;
}

// A stage ends where the next begins: the sample at that instant is the next stage's.
[[nodiscard]] Rows During(const FlightRecord& record, std::string_view stage) {
  Rows rows;
  for (const Row& row : record.Rows()) {
    const bool inside = std::ranges::any_of(record.stages, [&](const StageSpan& span) {
      return span.id == stage && span.start_s <= row[0] && row[0] < span.end_s;
    });
    if (inside) rows.push_back(&row);
  }
  return rows;
}

[[nodiscard]] Value TimeIn(const FlightRecord& record, std::string_view stage) {
  CompensatedSum total;
  for (const StageSpan& span : record.stages) {
    if (span.id == stage) total.Add(span.end_s - span.start_s);
  }
  const double seconds = total.Value();
  return seconds != 0.0 ? Value(seconds) : std::nullopt;
}

[[nodiscard]] Value EnergyKwh(const FlightRecord& record) {
  const std::vector<Row>& rows = record.Rows();
  if (rows.size() < 2) return std::nullopt;
  const std::size_t power = ColumnNamed("power_kw");
  CompensatedSum total;
  for (std::size_t i = 1; i < rows.size(); ++i) {
    total.Add(0.5 * (rows[i - 1][power] + rows[i][power]) * (rows[i][0] - rows[i - 1][0]));
  }
  const double energy = total.Value() / 3600;
  return std::isnan(energy) ? std::nullopt : Value(energy);
}

[[nodiscard]] Value LimitedSharePct(const std::vector<double>& limited) {
  if (limited.empty()) return std::nullopt;
  const auto count = std::ranges::count_if(limited, [](double drives) { return drives != 0.0; });
  return static_cast<double>(100 * count) / static_cast<double>(limited.size());
}

}  // namespace

std::span<const MetricField> MetricFields() {
  static const std::vector<MetricField> fields = Fields();
  return fields;
}

std::vector<FlightMetric> FlightMetrics(const FlightRecord& record, const Json& measured) {
  std::map<std::string, Value, std::less<>> values;
  const std::size_t altitude = ColumnNamed("altitude_m");
  Rows all, airborne;
  for (const Row& row : record.Rows()) {
    all.push_back(&row);
    if (row[altitude] > kAirborneM) airborne.push_back(&row);
  }
  if (!airborne.empty()) values["flight_time_s"] = (*airborne.back())[0] - (*airborne.front())[0];
  values["distance_km"] = record.TrackM() / 1000;
  values["energy_kwh"] = EnergyKwh(record);
  const std::vector<double> charge = Column(all, "soc_pct");
  if (!charge.empty()) values["soc_used_pct"] = charge.front() - charge.back();
  values["peak_power_kw"] = Highest(Column(all, "power_kw"));
  values["pad_error_m"] = measured.RealIf("landing_pad_error_m");
  for (const char* const id : {"building_clearance_m", "pad_overshoot_m", "required_ah", "available_ah", "parked_pad_error_m",
                               "landing_reserve_w", "landing_settled_s"}) {
    values[id] = measured.RealIf(id);
  }
  for (const auto& [stage, group] : {std::pair<const char*, std::string>{"conversion", "conversion"},
                                     std::pair<const char*, std::string>{"recover", "reconversion"}}) {
    const Rows part = During(record, stage);
    const std::vector<double> pitch = Column(part, "pitch_deg"), alpha = Column(Moving(part), "alpha_deg");
    values[group + "_time_s"] = TimeIn(record, stage);
    values[group + "_distance_m"] = Gain(Column(part, "track_m"));
    values[group + "_height_error_m"] = Largest(Deviations(part, "altitude_m", "altitude_ref_m"));
    values[group + "_height_change_m"] = Gain(Column(part, "altitude_m"));
    values[group + "_pitch_max_deg"] = Highest(pitch);
    values[group + "_pitch_min_deg"] = Lowest(pitch);
    values[group + "_alpha_max_deg"] = Highest(alpha);
    values[group + "_alpha_min_deg"] = Lowest(alpha);
  }
  const Rows cruise = During(record, "route_cruise");
  values["cruise_time_s"] = TimeIn(record, "route_cruise");
  values["cruise_speed_mps"] = Mean(Column(cruise, "airspeed_mps"));
  values["cruise_speed_error_mps"] = RootMeanSquare(Deviations(cruise, "airspeed_mps", "speed_ref_mps"));
  values["cruise_height_error_m"] = RootMeanSquare(Deviations(cruise, "altitude_m", "altitude_ref_m"));
  values["cruise_altitude_max_m"] = Highest(Column(all, "altitude_m"));
  const Rows moving = Moving(airborne);
  const std::vector<double> alpha = Column(moving, "alpha_deg"), load = Column(airborne, "load_factor");
  values["alpha_max_deg"] = Highest(alpha);
  values["alpha_min_deg"] = Lowest(alpha);
  values["beta_max_deg"] = Largest(Column(moving, "beta_deg"));
  values["roll_max_deg"] = Largest(Column(airborne, "roll_deg"));
  values["load_max_g"] = Highest(load);
  values["load_min_g"] = Lowest(load);
  values["limited_share_pct"] = LimitedSharePct(Column(airborne, "drives_limited"));

  std::vector<FlightMetric> metrics;
  for (const MetricField& field : MetricFields()) {
    const Value value = values[field.id];
    metrics.push_back({&field, value ? Value(RoundToDigits(*value, field.decimals)) : std::nullopt});
  }
  return metrics;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
