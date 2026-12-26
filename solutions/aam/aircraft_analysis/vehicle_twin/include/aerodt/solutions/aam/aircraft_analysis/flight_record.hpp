#pragma once

// What a flight test keeps: the same columns for every flight, the stages it went through and its figures.
//
//   FlightRecord record(profile.mass_kg);
//   record.Sample(NameOf(flight.Stage()), seen, flight.HeightReferenceM());  // after every step
//   const std::vector<FlightMetric> figures = FlightMetrics(record, flight.Metrics().ToRecord());
//
// A flight is sampled on its own clock, whether it was flown for the screen or only for its data, so two flights of one plan
// are compared sample for sample. The figures are worked out from the samples kept here and from nothing else.

#include <array>
#include <cstddef>
#include <functional>
#include <limits>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/runtime/flown_kp2.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

inline constexpr double kRecordPeriodS = 0.08;
inline constexpr std::size_t kRecordColumns = 105;
// A value the aircraft does not have, in a sample and in a row: a pack without cells, a command while it waits on its wheels.
inline constexpr double kNoValue = std::numeric_limits<double>::quiet_NaN();

struct RecordColumn {
  std::string id;
  std::string name;
  std::string name_en;
  std::string unit;
  std::string group;  // "flight", "control", "output", "aero", "drive", "wind"
  int decimals{};
  std::string reference;  // the column with what was asked for; empty: none
  std::function<double(const engine::runtime::Kp2Observation& seen, double height_ref_m)> read;  // none: the record's own
};
// In the order of a row. New columns go to the end: a stored record keeps its places.
[[nodiscard]] const std::array<RecordColumn, kRecordColumns>& RecordColumns();
// Throws std::out_of_range.
[[nodiscard]] std::size_t ColumnNamed(std::string_view id);

struct StageSpan {
  std::string id;
  double start_s{};
  double end_s{};
};
// A stopped or diverged flight can end without a terminal marker in the recorded stages.
[[nodiscard]] std::optional<std::string> LastFlightStage(std::span<const StageSpan> stages);

class FlightRecord {
 public:
  using Row = std::array<double, kRecordColumns>;

  explicit FlightRecord(double mass_kg, double interval_s = kRecordPeriodS) : mass_kg_(mass_kg), interval_s_(interval_s) {}

  // Keeps this moment if its time has come. Every change of the stage is kept, whenever it comes.
  void Sample(std::string_view stage, const engine::runtime::Kp2Observation& seen, std::optional<double> height_ref_m);

  double next_s{0.0};             // when the next sample is due
  std::vector<StageSpan> stages;  // what the flight went through so far

  [[nodiscard]] const std::vector<Row>& Rows() const { return rows_; }
  [[nodiscard]] double TrackM() const { return track_m_; }  // flown over the ground
  [[nodiscard]] double MassKg() const { return mass_kg_; }
  [[nodiscard]] double IntervalS() const { return interval_s_; }

 private:
  double mass_kg_;
  double interval_s_;
  std::vector<Row> rows_;
  double track_m_{0.0};
  std::optional<std::array<double, 2>> last_position_;
};

struct MetricField {
  std::string id;
  std::string name;
  std::string name_en;
  std::string unit;
  int decimals{};
  std::string group;  // "total", "conversion", "cruise", "reconversion", "envelope"
};
struct FlightMetric {
  const MetricField* field{};
  std::optional<double> value;  // rounded
};
[[nodiscard]] std::span<const MetricField> MetricFields();
// Every field in its order. `measured` is what the flight itself kept (TestMetrics): the buildings are not in the samples.
[[nodiscard]] std::vector<FlightMetric> FlightMetrics(const FlightRecord& record, const foundation::records::Json& measured);

}  // namespace aerodt::solutions::aam::aircraft_analysis
