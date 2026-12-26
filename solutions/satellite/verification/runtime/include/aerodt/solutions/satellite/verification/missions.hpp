#pragma once

// Missions of the ISDC close cluster: the stories of the scenario viewer
// (solutions/satellite/verification/ui/odt/scenario/odt_scenario_data.js) that the twin computes, under the
// viewer's ids, numbers and names.
//
// Each mission is a run of the four satellites of the cluster at the viewer's pass epoch, one
// second a step, by the cluster's rules (cluster_functions.hpp) with routes in the views. What a
// story takes as given is put into the run: data already on board, and its plan, the faults it
// brings at set times (a cut link, a failed satellite and how its restart ends). A mission is
// told one step at a time, all at once (Play) or at the pace it is watched, and can be judged at
// any step from what the run records. Nothing in a run is random, so a mission played again
// gives the same record, and one watched gives the record of one played here; Digest says
// whether it did.
//
//     n1  A images the area. The scene is analysed and kept, a copy goes A to B to D and down, and
//         once down it is kept in orbit as the original and two copies.
//     n2  D has three normal data waiting for the ground. A images the area, finds an event and
//         raises an urgent alert, which goes A to B to D and down before them.
//     a1  A is sending a datum for the ground by way of B when the A-B link is cut for 300 s. A
//         keeps it, goes round by C, and the ground checks its hash.
//     a3  A holds an original, B and C its copies. B fails and its restart does not help; the
//         copy it held is made again on D while the cluster's work goes on.
//
// The configuration of the run, the four orbits, the station and the imaged area, is put together
// in mission_simulation/missions.py. At its epoch A is over the area and D has been in contact
// with the station since 261 s before it (until 176 s after).

#include <array>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/satellite/mission_simulation/cluster_functions.hpp"
#include "aerodt/solutions/satellite/mission_simulation/configuration.hpp"
#include "aerodt/solutions/satellite/verification/run.hpp"

namespace aerodt::solutions::satellite::verification {

enum class Story { kBasicFlow, kUrgentFirst, kLinkCut, kNodeFailure };

// Number, name and situation are the viewer's.
struct StoryDescription {
  Story story;
  std::string_view id;
  std::string_view number;
  std::string_view name;
  std::string_view kind;  // normal or abnormal
  std::string_view situation;
  bool imaging;  // the area is imaged in it
};
// In the order they are offered.
[[nodiscard]] const std::array<StoryDescription, 4>& Stories();
// Throws std::invalid_argument for an id of none.
[[nodiscard]] const StoryDescription& StoryOf(std::string_view id);

// The cluster rules a story depends on (n2, a1, a3), each switched off to show that its check then fails.
struct MissionRules {
  bool priority{true};
  bool reroute{true};
  bool rereplicate{true};
};
// The rules the cluster runs a story by. `area` is the id of the imaged target.
[[nodiscard]] mission_simulation::ClusterRules ClusterRulesOf(Story story, const MissionRules& rules, const std::string& area);

// Where in the pass a mission starts: n1, n2 and a3 one second before A's ground point enters
// the area's circle, so the first step images it; a1 some seconds before D sees the station.
// Throws std::invalid_argument when neither happens within a pass.
[[nodiscard]] double StartS(Story story, const mission_simulation::Configuration& configuration,
                            const mission_simulation::Target& area);

struct MissionCheck {
  std::string name;
  bool passed{};
  std::string value;                  // what was found, as it is shown
  std::optional<std::string> target;  // what was wanted, where that is a figure

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct MissionJudgement {
  std::vector<MissionCheck> checks;
  std::optional<double> duration_s;  // how long the story took
  std::optional<double> recovery_s;  // how long until it was whole again

  [[nodiscard]] bool Passed() const;
};

// A fault a story brings, or the restart of the satellite that failed.
struct PlannedFault {
  double at_s{};                  // from the start of the story
  std::optional<FaultKind> kind;  // nothing for a restart
  std::string target;
  double duration_s{};
  bool recovered{};              // how a restart ends
  std::optional<double> done_s;  // when it was carried out

  [[nodiscard]] std::string_view KindWord() const { return kind ? seats::WordOf(*kind) : "restart"; }
  // What was planned. Whether it was carried out is added by whoever shows it.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// One story on its run. Built where the story starts, with what it takes as given on board.
// Advance() follows each step of the run: what is stored is measured, the plan is carried out
// where its time has come, and the story is followed until it is told. Judge() says at any step
// how each check stands; a story not told by its horizon has failed.
class Mission {
 public:
  static constexpr double kHorizonS = 120.0;  // a story not told by then has failed
  static constexpr double kSceneMb = 150.0;
  static constexpr double kLeadS = 20.0;  // a1: start this long before D sees the station, if it does not yet
  static constexpr double kCutAfterS = 3.0;
  static constexpr double kCutS = 300.0;
  static constexpr double kRestartAfterS = 10.0;
  static constexpr double kDownS = 3600.0;  // a3: B stays down for the whole mission
  static constexpr double kReroutedWithinS = 30.0;
  static constexpr double kRestoredWithinS = 60.0;

  // `run` is a new one of the mission's configuration, by the rules of ClusterRulesOf and with routes in
  // the views. It is taken to `start_s`, with nothing decided on the way.
  [[nodiscard]] static std::unique_ptr<Mission> Begin(Story story, std::shared_ptr<Run> run, double start_s, std::string area);
  // For the stories themselves; a mission is made by Begin.
  Mission(Story story, std::shared_ptr<Run> run, double start_s, std::string area);
  Mission(const Mission&) = delete;
  Mission& operator=(const Mission&) = delete;
  virtual ~Mission() = default;

  // ---- telling

  // What follows one step of the run.
  void Advance();
  // The run and its story for up to `steps` steps. The run ends where its story is told.
  void Tell(std::int64_t steps);
  // To the end.
  void Play();
  [[nodiscard]] bool Done() const { return told_s_.has_value(); }
  [[nodiscard]] bool Over() const { return run_->TimeS() >= start_s_ + kHorizonS; }
  [[nodiscard]] bool Finished() const { return Done() || Over(); }

  [[nodiscard]] const StoryDescription& Description() const { return description_; }
  [[nodiscard]] const std::shared_ptr<Run>& Told() const { return run_; }
  [[nodiscard]] double StartedS() const { return start_s_; }
  [[nodiscard]] std::optional<double> ToldS() const { return told_s_; }
  [[nodiscard]] double PeakMb() const { return peak_mb_; }
  [[nodiscard]] const std::vector<PlannedFault>& Plan() const { return plan_; }

  // ---- judging

  // The checks as they stand.
  [[nodiscard]] virtual MissionJudgement Judge() const = 0;
  // sha256 of the run's events. Throws std::invalid_argument when the run has let go of some.
  [[nodiscard]] std::string Digest() const;
  // The result as the analysis screen shows it.
  [[nodiscard]] foundation::records::Json Entry() const;
  // The story as the simulation screen shows it at this step. A check that has not come true is
  // waited for while the story goes on, and failed once it is over.
  [[nodiscard]] foundation::records::Json Live() const;

 protected:
  // Puts what the story takes as given on board, and makes its plan.
  virtual void Seed() {}
  // Whether the story has been told by now. Kept to what the run shows, with anything worth
  // remembering on the way.
  [[nodiscard]] virtual bool Follow() = 0;

  [[nodiscard]] const Run& Shown() const { return *run_; }
  [[nodiscard]] const std::string& Area() const { return area_; }
  std::string SeedDatum(const std::vector<std::string>& holders, const std::string& target_id, bool delivered = false,
                        std::optional<std::string> origin = {});
  void PlanFault(double at_s, FaultKind kind, const std::string& target, double duration_s);
  void PlanRestart(double at_s, const std::string& target, bool recovered);
  // When a planned fault, or the restart with no kind, was carried out.
  [[nodiscard]] std::optional<double> Planned(std::optional<FaultKind> kind, const std::string& target) const;
  // The living satellites that hold a datum, other than the one that holds its original.
  [[nodiscard]] std::vector<std::string> CopiesOf(const Datum& datum) const;
  [[nodiscard]] std::string Named(const std::vector<std::string>& satellites) const;
  [[nodiscard]] std::int64_t LostData() const;

 private:
  void Measure();
  void CarryOutPlan();

  const StoryDescription& description_;
  std::shared_ptr<Run> run_;
  std::string area_;
  double start_s_;
  double peak_mb_{0.0};
  std::optional<double> told_s_;
  std::vector<PlannedFault> plan_;
};

}  // namespace aerodt::solutions::satellite::verification
