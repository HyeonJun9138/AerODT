#pragma once

// Test and verification of an SDC run: performance figures from the run's record, and each
// requirement judged against them.
//
// A figure with nothing behind it is not a pass. Every figure carries how many samples it
// was computed from, and a requirement whose figure has none is INVALID, not PASS. A
// requirement about execution targets is not applicable (NA) to a run that has none.

#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/solutions/satellite/mission_simulation/configuration.hpp"

namespace aerodt::solutions::satellite::mission_simulation {

// What is worth sending has to be on the ground this long after its analysis. The same number stands in configuration.py.
inline constexpr double kDeliveryDeadlineS = 1800.0;

// How the lines to the execution targets did, all of them together.
struct TargetFacts {
  std::int64_t bound{};
  std::int64_t sent{};
  std::int64_t missing{};  // views nobody answered
  std::vector<double> latencies_ms;

  [[nodiscard]] static TargetFacts FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// When a datum was made, analysed and brought down. Nothing for what has not happened.
struct DatumFacts {
  double created_s{};
  std::optional<double> analysed_s;
  std::optional<bool> keep;
  std::optional<double> delivered_s;
  bool lost{};

  [[nodiscard]] static DatumFacts FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// What a run recorded, as far as it is judged by it.
struct RunFacts {
  std::string run_id;
  double time_s{};
  std::int64_t steps{};
  std::int64_t events{};
  std::vector<DatumFacts> data;
  std::int64_t overflows{};
  double battery_min{};  // 0 to 1
  std::int64_t isl_up{};
  std::int64_t isl_total{};
  foundation::records::OrderedMap<std::string, std::string> models;
  TargetFacts targets;

  [[nodiscard]] static RunFacts FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct Figure {
  std::string id;
  std::string name;
  std::string unit;
  std::int64_t samples{};
  std::optional<double> value;  // nothing when there is no sample behind it

  [[nodiscard]] static Figure FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

enum class Verdict { kPass, kFail, kInvalid, kNotApplicable };
[[nodiscard]] std::string_view WordOf(Verdict verdict);

struct JudgedRequirement {
  foundation::records::Json document;  // the requirement as it was given
  Verdict status{Verdict::kInvalid};
  std::optional<double> value;
  std::int64_t samples{};
};

struct VerificationReport {
  std::vector<Figure> figures;
  std::vector<JudgedRequirement> requirements;
  Verdict verdict{Verdict::kInvalid};  // of the run as a whole
  // What it was judged from.
  std::string run_id;
  double time_s{};
  std::int64_t events{};
  foundation::records::OrderedMap<std::string, std::string> models;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The two figures that say something only of a run with execution targets.
[[nodiscard]] std::span<const std::string_view> TargetFigures();

[[nodiscard]] std::vector<Figure> FiguresOf(const RunFacts& facts);
// `figure` is the one the requirement names, null when there is none of that name.
[[nodiscard]] Verdict Judge(const Requirement& requirement, const Figure* figure, bool has_targets);
// Figures, each requirement's verdict, and the verdict of the run as a whole.
[[nodiscard]] VerificationReport Evaluate(const RunFacts& facts, std::span<const Requirement> requirements);

}  // namespace aerodt::solutions::satellite::mission_simulation
