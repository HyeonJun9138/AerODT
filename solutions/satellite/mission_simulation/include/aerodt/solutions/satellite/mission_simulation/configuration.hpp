#pragma once

// Run configuration of the SDC twin as the calculations read it.
//
// configuration.py owns the document: its defaults, its limits and what is said when one is
// wrong. Every configuration goes through its `validate` before a run is built from it, and
// the document stays what is saved, sent and shown. This is its typed reading.

#include <cstdint>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/sdc.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/solutions/satellite/mission_simulation/orbit.hpp"

namespace aerodt::solutions::satellite::mission_simulation {

struct Scenario {
  std::string id;
  double epoch_unix_s{};
  double duration_s{};
  double step_s{};
  // The text of the seed: the scenes are drawn from it, not from a number. A whole number of
  // more than 64 bits is only right when the document gives it as text.
  std::string seed;

  // `epoch_utc` is a text; the caller hands in the moment it means (epoch_unix_s in configuration.py).
  [[nodiscard]] static Scenario FromRecord(const foundation::records::Json& record, double epoch_unix_s);
};

struct Station {
  std::string id;
  std::string name;  // empty when it has none
  double latitude_deg{};
  double longitude_deg{};
  double min_elevation_deg{};  // the mask: lower satellites are not heard

  [[nodiscard]] static Station FromRecord(const foundation::records::Json& record);
};

struct Target {
  std::string id;
  std::string name;  // empty when it has none
  double latitude_deg{};
  double longitude_deg{};
  double radius_km{};

  [[nodiscard]] static Target FromRecord(const foundation::records::Json& record);
};

// Figures that are handed on as they were given are `Number` (see engine/contracts/sdc.hpp).

struct PowerParameters {
  foundation::records::Number panel_w;
  double base_load_w{};
  double compute_load_w{};
  double transmit_load_w{};
  double battery_wh{};
  double initial_soc{};

  [[nodiscard]] static PowerParameters FromRecord(const foundation::records::Json& record);
};

struct CommunicationParameters {
  double isl_max_range_km{};
  foundation::records::Number isl_capacity_mbps;
  foundation::records::Number ground_capacity_mbps;
  foundation::records::Number isl_loss;
  double ground_loss_at_mask{};

  [[nodiscard]] static CommunicationParameters FromRecord(const foundation::records::Json& record);
};

struct ResourceParameters {
  foundation::records::Number storage_mb;

  [[nodiscard]] static ResourceParameters FromRecord(const foundation::records::Json& record);
};

struct MissionParameters {
  double analysis_s_per_mb{};
  double transfer_timeout_s{};

  [[nodiscard]] static MissionParameters FromRecord(const foundation::records::Json& record);
};

struct ObservationParameters {
  double capture_interval_s{};
  foundation::records::Number scene_mb;
  double min_sun_elevation_deg{};

  [[nodiscard]] static ObservationParameters FromRecord(const foundation::records::Json& record);
};

struct Parameters {
  PowerParameters power;
  CommunicationParameters communication;
  ResourceParameters resource;
  MissionParameters mission;
  ObservationParameters observation;

  [[nodiscard]] static Parameters FromRecord(const foundation::records::Json& record);
};

// The engineering model or verification PC that runs one satellite's operating functions.
struct ExecutionTarget {
  engine::contracts::sdc::Source kind{engine::contracts::sdc::Source::kEngineeringModel};
  std::string host;
  std::int64_t port{};

  [[nodiscard]] static ExecutionTarget FromRecord(const foundation::records::Json& record);
};

struct Requirement {
  enum class Comparison { kAtLeast, kAtMost };  // ">=", "<="

  std::string id;
  std::string kpi;  // the measured value it is held against; empty when it names none
  Comparison compare{Comparison::kAtLeast};
  double threshold{};
  // The requirement as it was given: a report answers with all of it, the name and the unit included.
  foundation::records::Json document;

  [[nodiscard]] static Requirement FromRecord(const foundation::records::Json& record);
};

struct Configuration {
  Scenario scenario;
  Shell constellation;
  std::vector<Station> stations;
  std::vector<Target> targets;
  // Which model fills each seat. Only the stand-ins exist until the other teams' models arrive.
  foundation::records::OrderedMap<std::string, std::string> models;
  Parameters parameters;
  // By satellite. All others run inside the twin.
  foundation::records::OrderedMap<std::string, ExecutionTarget> bindings;
  std::vector<Requirement> requirements;

  [[nodiscard]] static Configuration FromRecord(const foundation::records::Json& document, double epoch_unix_s);
};

}  // namespace aerodt::solutions::satellite::mission_simulation
