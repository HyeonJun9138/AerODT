#pragma once

// SDC verification twin: the seats other teams' work sits in.
//
// The five simulation models and the four operating functions are supplied by other teams.
// The twin calls them through the classes at the end of this file and nothing else, so a
// supplied model or the operating software replaces a stand-in without the run changing. The
// operating functions may also run outside this process, on an engineering model (EM) or a
// verification PC; the view they are given and the commands they return are then the same
// values carried as JSON (communication/sdc_link.py, wire version 1).
//
// `ToRecord` and `FromRecord` are that JSON form: it is recorded, shown and sent on the wire,
// and its keys are fixed here. A model or a rule set written in Python may take a seat too:
// communication/python/sdc_seats.hpp puts it there.
//
// Figures that come from the configuration are `Number`: a run signs its data with a hash over
// their text, and there 150 and 150.0 are two different values.

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::engine::contracts::sdc {

using foundation::records::Json;
using foundation::records::Number;
using Vector = std::array<double, 3>;  // x, y, z

// ---- the words of the records

// Who produced a value in the integrated state.
enum class Source { kSimulation, kEngineeringModel, kSoftware };

// The four operating functions a command is attributed to.
enum class OperatingFunction { kMissionComposition, kObservationAnalysis, kStoragePlacement, kTransmissionControl };

// What an operating function may ask the twin to carry out.
enum class CommandKind {
  kAnalyse,    // observation analysis: the verdict on one scene
  kReplicate,  // storage placement: copy to another satellite
  kSend,       // transmission control / tasking: hand over to a neighbour or a ground station
  kDrop,       // storage placement: release this satellite's copy
};

enum class LinkKind { kInterSatellite, kGround };

// In the order a shared link serves them.
enum class Priority { kUrgent, kNormal };

// A datum as the satellite holding it sees it.
enum class DatumState { kRaw, kAnalysing, kKept, kRejected };

// The word of each value, in the order of the enumeration.
template <typename Enumeration>
struct Spelling;
template <>
struct Spelling<Source> {
  static constexpr std::array<std::string_view, 3> kWords{"sim", "em", "sw"};
};
template <>
struct Spelling<OperatingFunction> {
  static constexpr std::array<std::string_view, 4> kWords{"mission_composition", "observation_analysis", "storage_placement",
                                                          "transmission_control"};
};
template <>
struct Spelling<CommandKind> {
  static constexpr std::array<std::string_view, 4> kWords{"analyse", "replicate", "send", "drop"};
};
template <>
struct Spelling<LinkKind> {
  static constexpr std::array<std::string_view, 2> kWords{"isl", "ground"};
};
template <>
struct Spelling<Priority> {
  static constexpr std::array<std::string_view, 2> kWords{"urgent", "normal"};
};
template <>
struct Spelling<DatumState> {
  static constexpr std::array<std::string_view, 4> kWords{"raw", "analysing", "kept", "rejected"};
};

template <typename Enumeration>
[[nodiscard]] constexpr std::string_view WordOf(Enumeration value) {
  return Spelling<Enumeration>::kWords[static_cast<std::size_t>(value)];
}

// Nothing for a word the enumeration does not have.
template <typename Enumeration>
[[nodiscard]] constexpr std::optional<Enumeration> Meaning(std::string_view word) {
  constexpr auto& words = Spelling<Enumeration>::kWords;
  for (std::size_t index = 0; index < words.size(); ++index) {
    if (words[index] == word) return static_cast<Enumeration>(index);
  }
  return std::nullopt;
}

// The keys a command has to carry besides its name.
[[nodiscard]] std::span<const std::string_view> KeysOf(CommandKind kind);

// ---- what the models answer

// One satellite at one time.
struct SatelliteState {
  std::string id;
  double time_s{};
  Vector position_ecef_m{};
  Vector velocity_ecef_mps{};
  double latitude_deg{};
  double longitude_deg{};
  double altitude_km{};
  bool sunlit{};
  double battery_soc{};  // 0 to 1
  Number generation_w;
  double load_w{};

  [[nodiscard]] static SatelliteState FromRecord(const Json& record);
  [[nodiscard]] Json ToRecord() const;
};

// One link at one time: between two satellites, or from the satellite `a` to the station `b`.
struct LinkState {
  std::string id;  // "a|b"
  std::string a;
  std::string b;
  LinkKind kind{LinkKind::kInterSatellite};
  bool available{};
  double range_km{};
  std::optional<double> elevation_deg;  // of a ground link: the satellite above the station's horizon
  double delay_ms{};
  Number loss;  // the share of the frames that is lost, 0 to 1
  Number capacity_mbps;
  bool fault{};  // cut by a fault. The run says so, not the model.

  [[nodiscard]] static LinkState FromRecord(const Json& record);
  [[nodiscard]] Json ToRecord() const;
};

// What a scene shows. The stand-in model describes it with these members; what a supplied
// model adds to them is kept as it is.
struct SceneDescription {
  std::string content;  // what kind of description it is; empty when it does not say
  std::optional<Number> cloud_fraction;
  std::optional<std::int64_t> objects;
  Json::Record more;

  [[nodiscard]] static SceneDescription FromRecord(const Json& record);
  [[nodiscard]] Json ToRecord() const;
};

// One scene a satellite took during a step.
struct Scene {
  std::string satellite_id;
  std::string target_id;
  double time_s{};
  double latitude_deg{};
  double longitude_deg{};
  Number size_mb;
  SceneDescription description;  // "scene" in the record

  [[nodiscard]] static Scene FromRecord(const Json& record);
  [[nodiscard]] Json ToRecord() const;
};

// Computing and storage one satellite has.
struct Capacity {
  Number storage_mb;
  std::int64_t jobs{1};  // analyses at a time

  [[nodiscard]] static Capacity FromRecord(const Json& record);
  [[nodiscard]] Json ToRecord() const;
};

// ---- what a satellite's operating functions are shown

struct SatelliteView {
  // The one whose functions are asked.
  struct Satellite {
    std::string id;
    double latitude_deg{};
    double longitude_deg{};
    double altitude_km{};
    Vector position_ecef_m{};
    Vector velocity_ecef_mps{};
    bool sunlit{};
    double battery_soc{};
  };
  struct Resources {
    bool compute_busy{};
    Number storage_used_mb;
    Number storage_capacity_mb;
  };
  struct Link {
    std::string to;
    LinkKind kind{LinkKind::kInterSatellite};
    bool available{};
    double delay_ms{};
    Number loss;
    Number capacity_mbps;
    double range_km{};
  };
  struct Neighbour {
    std::string id;
    bool alive{};
    bool compute_busy{};
    std::int64_t backlog{};  // scenes waiting for their analysis
    Number storage_free_mb;
    bool ground_in_view{};
    std::optional<double> next_ground_contact_s;
  };
  struct Datum {
    std::string id;
    Number size_mb;
    double created_s{};
    std::string target_id;
    DatumState state{DatumState::kRaw};
    // Where several transfers want one link, urgent data go first.
    Priority priority{Priority::kNormal};
    std::vector<std::string> replicas;  // the other living satellites that hold it, by name
    bool moving{};                      // being handed over
    bool copying{};
    bool delivered{};
    std::optional<SceneDescription> scene;  // of raw data and data under analysis
  };
  // Something that happened to this satellite's work since its last view.
  struct Notice {
    std::string type;
    double time_s{};
    std::string data_id;
    std::string to;
  };
  // For each satellite this one can reach over the links that are up, and each station one of
  // those sees, the fewest-hop path from here with both ends included. A failed satellite is
  // neither reached nor passed through.
  using Routes = foundation::records::OrderedMap<std::string, std::vector<std::string>>;

  std::string run_id;
  std::int64_t sequence{};  // "seq" in the record
  double time_s{};          // "sim_time_s" in the record
  std::string utc;
  Satellite satellite;
  Resources resources;
  std::vector<Link> links;
  std::vector<Neighbour> neighbours;
  std::optional<double> next_ground_contact_s;
  std::vector<Datum> data;
  std::vector<Notice> events;
  std::optional<Routes> routes;  // only in a run that was built with routes on

  // The links that are up, by where they lead. They point into this view.
  [[nodiscard]] foundation::records::OrderedMap<std::string, const Link*> LinksUp() const;

  [[nodiscard]] static SatelliteView FromRecord(const Json& record);
  [[nodiscard]] Json ToRecord() const;
};

// ---- what the operating functions answer

// What the analysis of a scene found.
struct Verdict {
  bool keep{};
  std::optional<Number> cloud_fraction;
  std::optional<std::int64_t> objects;
  // The scene shows an event: a small kept datum telling of it is made on this satellite with
  // this priority.
  std::optional<Priority> alert;
};

struct Command {
  // Why a record that came from outside is not a command.
  enum class Defect { kUnknownCommand, kMissingField };

  std::optional<OperatingFunction> function;  // nothing when it is attributed to none of the four
  CommandKind kind{CommandKind::kDrop};
  std::string data_id;
  std::string to;                  // replicate, send: a satellite, for send also a station
  std::optional<Verdict> verdict;  // analyse; nothing when the one given is no verdict

  // The four commands, as a rule asks for them.
  [[nodiscard]] static Command Analyse(OperatingFunction function, std::string data_id, Verdict verdict);
  [[nodiscard]] static Command Replicate(OperatingFunction function, std::string data_id, std::string to);
  [[nodiscard]] static Command Send(OperatingFunction function, std::string data_id, std::string to);
  [[nodiscard]] static Command Drop(OperatingFunction function, std::string data_id);

  // Only of a command that was read from a record: the twin refuses one with a defect and
  // answers with the name it was given.
  std::optional<Defect> defect;
  Json name;

  // Never throws: what cannot be read is told by `defect`, an empty identifier or no verdict.
  [[nodiscard]] static Command FromRecord(const Json& record);
  [[nodiscard]] Json ToRecord() const;
};

template <>
struct Spelling<Command::Defect> {
  static constexpr std::array<std::string_view, 2> kWords{"unknown_command", "missing_field"};
};

// ---- the seats

// Orbit propagation and power: one satellite's state at a time.
class SatelliteModel {
 public:
  virtual ~SatelliteModel() = default;
  // `load_w` was drawn during the step of `step_s` seconds that ends at `time_s`, from a
  // battery that was charged to `battery_soc` before it.
  [[nodiscard]] virtual SatelliteState State(const std::string& satellite_id, double time_s, double step_s, double load_w,
                                             double battery_soc) = 0;
};

// Contact opportunities, delay and loss: the state of every link at a time.
class CommunicationModel {
 public:
  using Pair = std::pair<std::string, std::string>;

  virtual ~CommunicationModel() = default;
  [[nodiscard]] virtual std::vector<LinkState> Links(double time_s, std::span<const SatelliteState> satellites) = 0;
  // When the satellite next sees a station, `time_s` itself while it does; nothing when it is
  // not known to.
  [[nodiscard]] virtual std::optional<double> NextGroundContactS(const std::string& satellite_id, double time_s) = 0;
  // The satellites that have a link with each other, up or not: who is whose neighbour.
  [[nodiscard]] virtual std::vector<Pair> Pairs() const = 0;
};

// Scene supply: what each satellite images during a step, with place and time.
class ObservationModel {
 public:
  virtual ~ObservationModel() = default;
  [[nodiscard]] virtual std::vector<Scene> Scenes(double time_s, double step_s, std::span<const SatelliteState> satellites) = 0;
};

class ResourceModel {
 public:
  virtual ~ResourceModel() = default;
  [[nodiscard]] virtual Capacity CapacityOf(const std::string& satellite_id) = 0;
};

// How long carrying out a command takes on a simulated satellite, and the power it draws.
class MissionExecutionModel {
 public:
  virtual ~MissionExecutionModel() = default;
  [[nodiscard]] virtual double AnalysisSeconds(const std::string& satellite_id, double size_mb) = 0;
  [[nodiscard]] virtual double TransferMegabytes(const LinkState& link, double step_s) = 0;
  [[nodiscard]] virtual double LoadW(bool computing, bool transmitting) = 0;
};

// One model for each seat.
struct SimulationModels {
  std::shared_ptr<SatelliteModel> satellite;
  std::shared_ptr<CommunicationModel> communication;
  std::shared_ptr<ObservationModel> observation;
  std::shared_ptr<ResourceModel> resource;
  std::shared_ptr<MissionExecutionModel> mission_execution;
};

// Mission composition, observation analysis, storage placement and transmission control for
// one satellite: given its view of the situation, the commands it wants carried out.
class OperatingFunctions {
 public:
  virtual ~OperatingFunctions() = default;
  [[nodiscard]] virtual std::vector<Command> Decide(const SatelliteView& view) = 0;
};

}  // namespace aerodt::engine::contracts::sdc
