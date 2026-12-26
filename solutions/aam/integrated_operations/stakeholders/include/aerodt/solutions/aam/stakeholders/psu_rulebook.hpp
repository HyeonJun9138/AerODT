#pragma once

// A PSU's judgement written down as rules, one ordered list a situation.
//
// The managed-traffic engine (engine/simulation/managed_traffic.hpp) stops at every clash and asks the PSU seat what to do. A
// rulebook is one way to answer: for each situation, rules are tried from the top; the first whose conditions all hold gives
// the action; if none holds, the situation's `otherwise` does. When the engine reports that an action cannot be carried out
// (no other route, the hold would pass its limit), that rule is skipped and the next is tried.
//
// Everything a rule can say is drawn from fixed lists, so a rulebook is data a person edits on screen, not code. The words
// follow the existing decision charts (decision_policy.hpp).
//
// This module decides; it holds no traffic state and changes none.

#include <array>
#include <cstddef>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/simulation/managed_traffic.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/route_network_definition.hpp"

namespace aerodt::solutions::aam::stakeholders {

inline constexpr int kRulebookSchemaVersion = 1;
inline constexpr std::size_t kMaxRules = 8;
inline constexpr std::size_t kMaxConditions = 3;

// What a rule can look at.
enum class RuleField {
  kNeeded,
  kDelay,
  kHeld,
  kGroundWait,
  kReserve,
  kPassengers,
  kDistance,
  kAlternatives,
  kHour,
  kLandingOnlyFato,
};
inline constexpr std::size_t kRuleFieldCount = 10;
[[nodiscard]] std::string_view NameOf(RuleField field);
// The figures by field. A rule that asks for one that is not known does not hold.
using RuleFigures = std::array<std::optional<double>, kRuleFieldCount>;
[[nodiscard]] RuleFigures FiguresOf(const engine::simulation::TrafficFigures& figures);

enum class RuleComparison { kAtLeast, kMoreThan, kLessThan, kAtMost };
[[nodiscard]] std::string_view NameOf(RuleComparison comparison);

struct RuleCondition {
  RuleField field{RuleField::kNeeded};
  RuleComparison comparison{RuleComparison::kAtLeast};
  double value{};

  [[nodiscard]] bool Holds(const RuleFigures& figures) const;
};

struct RuleOutcome {
  engine::simulation::TrafficAction action{engine::simulation::TrafficAction::kGroundWait};
  std::optional<double> limit;
};

struct TrafficRule {
  std::string id;
  std::vector<RuleCondition> when;  // all of them
  RuleOutcome then;
};

struct SituationRules {
  std::vector<TrafficRule> rules;
  RuleOutcome otherwise;
};

struct Rulebook {
  std::string name;
  engine::simulation::TrafficOrder order;
  std::array<SituationRules, engine::simulation::kTrafficSituations.size()> situations;
  models::RecordStamps stamps;

  // A normalised rulebook. Throws foundation::text::Refusal with "field: reason".
  [[nodiscard]] static Rulebook Validated(const foundation::records::Json& raw);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  [[nodiscard]] const SituationRules& Of(engine::simulation::TrafficSituation situation) const {
    return situations[static_cast<std::size_t>(situation)];
  }
};

// Answers the engine's questions from a rulebook.
class RulebookSeat : public engine::simulation::TrafficSeat {
 public:
  explicit RulebookSeat(Rulebook rulebook) : rulebook_(std::move(rulebook)) {}

  [[nodiscard]] const Rulebook& Rules() const { return rulebook_; }
  [[nodiscard]] std::optional<engine::simulation::TrafficAnswer> Decide(engine::simulation::TrafficSituation situation,
                                                                        const engine::simulation::TrafficFigures& figures,
                                                                        std::span<const std::string> refused) override {
    return Answer(situation, FiguresOf(figures), refused);
  }
  [[nodiscard]] std::optional<engine::simulation::TrafficAnswer> Answer(engine::simulation::TrafficSituation situation,
                                                                        const RuleFigures& figures,
                                                                        std::span<const std::string> refused) const;

 private:
  Rulebook rulebook_;
};

// Alternative starting points for comparing hypothetical rulebooks.
[[nodiscard]] foundation::records::Json RulebookTemplates();
// Everything an editor can offer, with its words.
[[nodiscard]] foundation::records::Json RulebookOptions();

}  // namespace aerodt::solutions::aam::stakeholders
