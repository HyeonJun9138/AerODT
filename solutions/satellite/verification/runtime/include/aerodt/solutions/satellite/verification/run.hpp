#pragma once

// One SDC verification run: its clock, its current state and the order things happen in.
//
// The run is the only owner of its state. Models are asked and operating functions are
// asked; neither holds a copy. What leaves is a snapshot (plain values) for display and
// recording, and one satellite's view for its operating functions.
//
// Order of one step, fixed so that the same configuration always gives the same run:
//
//     clock advance
//     -> faults that have run out are cleared
//     -> satellite model: every satellite's position and power, from the last step's load
//     -> communication model: every link, with faults applied
//     -> observation model: scenes taken during the step are stored where they were taken
//     -> mission execution: analyses and transfers under way move on by one step, urgent data
//        first on a link several transfers want
//     -> operating functions: each living satellite is shown its view and its commands are
//        carried out; a satellite run outside this process has the commands that arrived
//        for it applied instead, and its view is handed back to be sent
//     -> the load each satellite draws in the next step, and the samples verification uses
//
// A satellite run outside (an engineering model or a verification PC) only computes: it is
// told the situation and answers with commands. The twin still moves the satellite, its
// links, its storage and its data.
//
// One thread at a time asks or advances a run.

#include <array>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/sdc.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/solutions/satellite/mission_simulation/configuration.hpp"
#include "aerodt/solutions/satellite/mission_simulation/orbit.hpp"
#include "aerodt/solutions/satellite/mission_simulation/verification.hpp"
#include "aerodt/solutions/satellite/verification/run_events.hpp"

namespace aerodt::solutions::satellite::verification {

struct Fault {
  std::string id;
  FaultKind kind{FaultKind::kNode};
  std::string target;
  double from_s{};
  double until_s{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// One datum: a scene, an alert raised by one, or what a mission found on board.
struct Datum {
  // What its analysis said, and where that was computed.
  struct Analysed {
    std::optional<foundation::records::Number> cloud_fraction;
    std::optional<std::int64_t> objects;
    seats::Source source{seats::Source::kSimulation};
  };

  std::string id;
  std::string origin;
  std::string target_id;
  double created_s{};
  foundation::records::Number size_mb;
  std::optional<seats::SceneDescription> scene;
  std::vector<std::string> holders;  // the satellites that have it, in the order they got it
  std::optional<double> analysed_s;
  std::string analysed_by;
  bool keep{};  // says something once it is analysed
  std::optional<Analysed> verdict;
  std::optional<double> delivered_s;
  std::string station;
  bool lost{};
  seats::Priority priority{seats::Priority::kNormal};
  std::string source;  // of an alert: the scene that shows the event
  // sha256 of what it holds, taken when it is made and again when it reaches the ground.
  std::string hash;

  [[nodiscard]] std::string Digest() const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct Transfer {
  enum class Kind { kCopy, kMove };

  Datum* datum{};
  std::string from;
  std::string to;
  foundation::records::Number remaining_mb;
  Kind kind{Kind::kCopy};
  double waited_s{};
  bool active{};  // served in the last step
  double asked_s{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Which commands were accepted and which were refused, with the reason.
struct CommandOutcome {
  struct Rejection {
    std::size_t index{};
    foundation::records::Json command;  // the name it was given
    Refusal reason{Refusal::kUnknownCommand};
  };
  bool readable{true};  // false for an answer that holds no commands, or comes from nobody known
  std::vector<std::size_t> accepted;
  std::vector<Rejection> rejected;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// One answer that arrived for a satellite run outside: nothing in it when it could not be read.
struct Delivery {
  std::optional<std::vector<seats::Command>> commands;
  std::optional<seats::Source> source;
};

// What the samples of the steps add up to.
struct RunSamples {
  std::int64_t steps{};
  double battery_min{};
  std::int64_t isl_up{};
  std::int64_t isl_total{};
  std::int64_t overflows{};
};

class Run {
 public:
  // What a run keeps of one satellite besides its state from the model.
  struct Satellite {
    std::string name;  // the one it is shown by: its own, or its id
    std::int64_t plane{};
    std::int64_t slot{};
    double battery_soc{};
    double load_w{};      // drawn in the next step
    double busy_share{};  // of the last steps, how much of the time it computed
    bool low_battery{};
    bool ground_in_view{};
    std::vector<Datum*> holdings;                      // in the order it got them
    std::vector<seats::SatelliteView::Notice> recent;  // since its last view
    std::vector<std::size_t> peers;                    // the satellites it has links with, sorted by id
    std::vector<std::size_t> links;                    // the links that end at it, among Links()
  };
  // An analysis under way. They are kept in the order they were begun.
  struct Analysis {
    std::size_t satellite{};
    Datum* datum{};
    seats::Command command;
    double remaining_s{};
  };
  using Views = std::vector<std::pair<std::string, seats::SatelliteView>>;

  static constexpr double kLowBattery = 0.1;
  static constexpr std::size_t kEventLimit = 5000;
  // An alert an analysis raises (an `alert` in its verdict): place, time and kind of the event, a thumbnail.
  static constexpr double kAlertMb = 0.05;
  static constexpr std::size_t kCommandsAtOnce = 64;

  // `document` is the checked configuration (configuration.py `validate`) and `epoch_unix_s` the moment
  // its `epoch_utc` means. Routes cost a search each step, so views carry them only when asked for.
  Run(const foundation::records::Json& document, double epoch_unix_s, std::string run_id, seats::SimulationModels models,
      std::shared_ptr<seats::OperatingFunctions> functions, bool routes);
  Run(const Run&) = delete;
  Run& operator=(const Run&) = delete;
  virtual ~Run() = default;

  // ---- the clock and the step

  // Advance by one step. `external` are satellites whose functions run outside this process,
  // `incoming` the answers that arrived for them. Hands back each external satellite's view, to
  // be sent to whatever runs it.
  Views Step(const std::set<std::string>& external = {}, const std::map<std::string, std::vector<Delivery>>& incoming = {});
  // Up to `steps` steps with every satellite simulated, until the run is finished.
  void Advance(std::int64_t steps);
  [[nodiscard]] bool Finished() const { return time_s_ >= duration_s_; }
  [[nodiscard]] double TimeS() const { return time_s_; }
  [[nodiscard]] double StepS() const { return step_s_; }
  [[nodiscard]] double DurationS() const { return duration_s_; }
  void EndAt(double duration_s) { duration_s_ = duration_s; }
  [[nodiscard]] std::int64_t Sequence() const { return sequence_; }
  // `time_s` seconds into the run as a UTC text, whole seconds.
  [[nodiscard]] std::string Utc(double time_s) const;

  // ---- faults

  // The satellites that have failed.
  [[nodiscard]] std::set<std::string> Dead() const;
  [[nodiscard]] bool IsDead(std::string_view satellite) const;
  // Throws std::invalid_argument when kind and target do not go together. No duration: what was given is no number.
  const Fault& InjectFault(std::string_view kind, const std::string& target, std::optional<double> duration_s);
  bool ClearFault(const std::string& fault_id);
  // A restart of a failed satellite and how it ended, as the scenario gives it. One that
  // recovers has its node faults cleared; one that does not stays down.
  void Restart(const std::string& satellite, bool recovered);
  [[nodiscard]] const std::vector<Fault>& Faults() const { return faults_; }

  // ---- data and commands

  // Data already on board when a mission starts, as its situation describes them: analysed,
  // kept and held by `holders`, the first of them holding the original unless `origin` names
  // another. `delivered` is one that reached the ground earlier and is kept in orbit. Answers its id.
  std::string Seed(const std::vector<std::string>& holders, std::optional<double> size_mb,
                   const std::string& target_id = "SEEDED", std::string_view priority = "normal", bool delivered = false,
                   std::optional<std::string> origin = {});
  // Carry out one satellite's commands; a refused command changes nothing.
  CommandOutcome Apply(const std::string& satellite, const Delivery& delivery);
  // What became of the answers applied for satellites run outside, in the last step.
  [[nodiscard]] const foundation::records::OrderedMap<std::string, std::vector<CommandOutcome>>& Outcomes() const {
    return outcomes_;
  }
  [[nodiscard]] foundation::records::Number UsedMb(const std::string& satellite) const;
  // Null when there is none of that name.
  [[nodiscard]] const Datum* FindDatum(const std::string& id) const;
  // In the order they were made.
  [[nodiscard]] const std::vector<std::unique_ptr<Datum>>& Data() const { return data_; }
  // delivered, lost, analysing, raw, kept or rejected.
  [[nodiscard]] std::string_view StateOf(const Datum& datum) const;

  // ---- what a satellite's operating functions are shown

  [[nodiscard]] seats::SatelliteView ViewOf(const std::string& satellite);
  // Fewest-hop paths from a satellite over the links that are up, both ends included: to
  // each satellite it can reach and to each station one of those sees. A failed satellite is
  // neither reached nor passed through, its links being down. Equal hops go to the shorter
  // path in kilometres, then by name, so the same situation always gives the same path.
  [[nodiscard]] seats::SatelliteView::Routes RoutesOf(const std::string& satellite);

  // ---- what leaves

  [[nodiscard]] const std::deque<Event>& Events() const { return events_; }  // the last kEventLimit of them
  [[nodiscard]] std::int64_t EventTotal() const { return event_total_; }
  // How many of each event, and of what became of the data and the commands.
  [[nodiscard]] const foundation::records::OrderedMap<std::string, std::int64_t>& Counts() const { return counts_; }
  [[nodiscard]] const RunSamples& Samples() const { return samples_; }
  [[nodiscard]] double CarriedMb(seats::LinkKind kind) const { return carried_mb_[static_cast<std::size_t>(kind)]; }
  // What verification is computed from.
  [[nodiscard]] mission_simulation::RunFacts Facts(const mission_simulation::TargetFacts& targets = {}) const;
  [[nodiscard]] mission_simulation::VerificationReport Verify(const mission_simulation::TargetFacts& targets = {}) const;
  // The run as plain values. `sources` says who runs each satellite's functions; the last `events`
  // events and `data` data are shown, the newest first.
  [[nodiscard]] foundation::records::Json Snapshot(const std::map<std::string, std::string>& sources = {},
                                                   std::int64_t events = 60, std::int64_t data = 40) const;

  // ---- who is in it

  [[nodiscard]] const std::string& Id() const { return run_id_; }
  [[nodiscard]] const mission_simulation::Configuration& Configured() const { return configuration_; }
  [[nodiscard]] const std::vector<std::string>& Order() const { return order_; }
  [[nodiscard]] const std::string& NameOf(const std::string& satellite) const { return satellites_[IndexOf(satellite)].name; }
  // Its state as it is kept, in the order of Order().
  [[nodiscard]] const std::vector<Satellite>& Satellites() const { return satellites_; }
  [[nodiscard]] const std::vector<seats::SatelliteState>& States() const { return states_; }
  [[nodiscard]] const std::vector<seats::LinkState>& Links() const { return links_; }
  [[nodiscard]] const std::vector<Transfer>& Transfers() const { return transfers_; }
  [[nodiscard]] const std::vector<Analysis>& Analyses() const { return analyses_; }

 private:
  // Throws MissingField when there is no satellite of that name.
  [[nodiscard]] std::size_t IndexOf(const std::string& satellite) const;
  [[nodiscard]] bool IsSatellite(const std::string& name) const { return index_.contains(name); }
  [[nodiscard]] bool IsStation(const std::string& name) const { return stations_.contains(name); }

  CommandOutcome Apply(std::size_t satellite, const std::vector<seats::Command>& commands, seats::Source source);
  void Observe(double step_s);  // satellite and communication models at the current time
  void Sample();
  void Record(EventDetail detail);
  void Count(const std::string& what);
  void ExpireFaults();

  Datum& NewDatum(const std::string& origin, const std::string& target_id, foundation::records::Number size_mb,
                  std::optional<seats::SceneDescription> scene, double created_s, seats::Priority priority,
                  const std::string& source = {});
  void Capture(const seats::Scene& scene);
  void RaiseAlert(std::size_t satellite, const Datum& scene, seats::Priority priority);
  void Hold(std::size_t satellite, Datum& datum);
  void Release(std::size_t satellite, Datum& datum);
  [[nodiscard]] bool Holds(std::size_t satellite, const Datum& datum) const;
  [[nodiscard]] foundation::records::Number UsedMb(std::size_t satellite) const;
  [[nodiscard]] foundation::records::Number FreeMb(std::size_t satellite) const;

  void FinishAnalysis(std::size_t satellite, Datum& datum, const seats::Verdict& verdict, seats::Source source);
  void AdvanceAnalyses(const std::vector<bool>& dead);
  void AdvanceTransfers();
  void Arrive(const Transfer& transfer);
  // Something a satellite's functions should hear about in its next view.
  void TellAborted(std::size_t satellite, const Transfer& transfer);
  // The link between a satellite and somebody, null when they have none.
  [[nodiscard]] const seats::LinkState* LinkBetween(std::size_t satellite, const std::string& other) const;
  [[nodiscard]] const Analysis* AnalysisOn(std::size_t satellite) const;
  std::optional<Refusal> CarryOut(std::size_t satellite, const seats::Command& command, seats::Source source);
  std::optional<Refusal> BeginAnalysis(std::size_t satellite, Datum& datum, const seats::Command& command,
                                       seats::Source source);
  std::optional<Refusal> BeginTransfer(std::size_t satellite, Datum& datum, const seats::Command& command);
  void Drop(std::size_t satellite, Datum& datum);

  [[nodiscard]] seats::SatelliteView ViewOf(std::size_t satellite);
  [[nodiscard]] seats::SatelliteView::Datum Shown(std::size_t satellite, const Datum& datum,
                                                  std::span<const Transfer* const> outgoing) const;
  // Which links are up, for the routes: looked at once a step, when the first route is asked for.
  void LookAtTheRoads();

  foundation::records::Json document_;
  mission_simulation::Configuration configuration_;
  std::string run_id_;
  seats::SimulationModels models_;
  std::shared_ptr<seats::OperatingFunctions> functions_;

  std::vector<mission_simulation::Member> members_;
  std::vector<std::string> order_;
  std::unordered_map<std::string, std::size_t> index_;  // by name, the place in order_, satellites_ and states_
  std::vector<std::size_t> by_name_;                    // each satellite's place among the sorted names
  std::set<std::string> stations_;
  std::vector<seats::CommunicationModel::Pair> pairs_;

  double step_s_;
  double duration_s_;
  double time_s_{0.0};
  std::int64_t sequence_{0};
  std::vector<Satellite> satellites_;
  std::vector<seats::SatelliteState> states_;
  std::vector<seats::LinkState> links_;

  std::vector<std::unique_ptr<Datum>> data_;
  std::unordered_map<std::string, Datum*> datum_by_id_;
  std::vector<Analysis> analyses_;
  std::vector<Transfer> transfers_;
  std::vector<Fault> faults_;
  std::int64_t fault_number_{0};

  std::deque<Event> events_;
  std::int64_t event_total_{0};
  foundation::records::OrderedMap<std::string, std::int64_t> counts_;
  RunSamples samples_;
  foundation::records::OrderedMap<std::string, std::vector<CommandOutcome>> outcomes_;
  std::array<double, 2> carried_mb_{};  // by LinkKind

  bool route_views_;
  // Satellites are places among the sorted names here.
  struct Roads {
    struct End {
      std::size_t satellite{};
      double length_km{};
    };
    std::int64_t sequence{-1};
    std::vector<const std::string*> names;
    std::vector<bool> dead;
    std::vector<std::vector<End>> ends;               // over the links up, from each satellite
    std::map<std::string, std::vector<End>> seen_by;  // who sees each station
  };
  Roads roads_;
};

}  // namespace aerodt::solutions::satellite::verification
