// The operating procedure and the fees of a capacity study: what somebody sent, checked.

#include <stdexcept>
#include <string>
#include <unordered_set>
#include <utility>

#include "aerodt/engine/simulation/vertiport_capacity.hpp"
#include "aerodt/foundation/records/field_checks.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/refusal.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::engine::simulation {

using foundation::records::Json;
using foundation::records::OrNull;
using foundation::text::CharacterCount;

namespace {

constexpr int kMaxSeats = 30;
constexpr double kLongestReadyS = 7200.0;
constexpr double kHighestFee = 1e9;
constexpr std::size_t kLabelMaxLength = 30;
constexpr std::size_t kStepIdMaxLength = 20;
constexpr std::size_t kStandIdMaxLength = 12;
constexpr std::size_t kCurrencyMaxLength = 8;
constexpr models::AllowedRange kHoursRange{1.0, 24.0};
constexpr int kMaxStands = static_cast<int>(models::kMaxDesignStands);

[[noreturn]] void Refuse(std::string reason) { throw foundation::text::Refusal(std::move(reason)); }

// The fields of one object, by the name they have in a refusal.
class Fields {
 public:
  explicit Fields(const Json& record, std::string prefix = {}) : record_(record), prefix_(std::move(prefix)) {}

  // Nothing when the field was left out or is null.
  [[nodiscard]] const Json* Given(const char* key) const {
    const Json* const given = record_.Find(key);
    return given && !given->IsNull() ? given : nullptr;
  }
  [[nodiscard]] std::optional<double> RealIf(const char* key, double low, double high) const {
    const Json* const given = Given(key);
    if (!given) return std::nullopt;
    return foundation::records::CheckedReal(*given, prefix_ + key, low, high);
  }
  void Read(const char* key, double low, double high, double& value) const {
    if (const auto given = RealIf(key, low, high)) value = *given;
  }
  [[nodiscard]] int Whole(const char* key, int low, int high, int otherwise) const {
    const Json* const given = record_.Find(key);
    if (!given) return otherwise;
    if (!given->IsInteger() || given->AsInteger() < low || given->AsInteger() > high)
      Refuse(prefix_ + key + ": whole number from " + std::to_string(low) + " to " + std::to_string(high));
    return static_cast<int>(given->AsInteger());
  }
  template <typename Options, typename Rule>
  void Choose(const char* key, const Options& options, Rule& rule) const {
    if (const Json* const given = Given(key)) rule = Named(key, *given, options);
  }
  template <typename Options>
  [[nodiscard]] auto Named(const char* key, const Json& given, const Options& options) const {
    std::string names;
    for (const auto& option : options) {
      if (given.IsText() && given.AsText() == option.id) return option.rule;
      if (!names.empty()) names += ", ";
      names += option.id;
    }
    Refuse(prefix_ + key + ": one of " + names);
  }

 private:
  const Json& record_;
  std::string prefix_;
};

[[nodiscard]] std::string Indexed(const char* list, std::size_t index) {
  return std::string(list) + "[" + std::to_string(index) + "]";
}

[[nodiscard]] std::string FirstCharacters(const std::string& text, std::size_t count) {
  std::size_t at = 0;
  for (std::size_t taken = 0; taken < count && at < text.size(); ++taken)
    static_cast<void>(foundation::text::NextCharacter(text, at));
  return text.substr(0, at);
}

[[nodiscard]] TurnaroundStep StepOf(const Json& raw, std::size_t index) {
  const std::string field = Indexed("turnaround", index);
  if (!raw.IsRecord()) Refuse(field + ": object expected");
  TurnaroundStep step;
  if (const Json* const label = raw.Find("label"); label && label->IsText())
    step.label = foundation::text::Stripped(label->AsText());
  if (step.label.empty() || CharacterCount(step.label) > kLabelMaxLength) Refuse(field + ".label: 1-30 characters expected");
  if (const Json* const charger = raw.Find("charger")) {
    if (!charger->IsBool()) Refuse(field + ".charger: true or false expected");
    step.charger = charger->AsBool();
  }
  const Json* const id = raw.Find("id");
  step.id = FirstCharacters(id && id->Truthy() ? foundation::records::LooseText(*id) : "step" + std::to_string(index + 1),
                            kStepIdMaxLength);
  Fields(raw, field + ".").Read("seconds", 0, 7200, step.seconds);
  return step;
}

[[nodiscard]] std::vector<DeckOperations::Parked> ParkedOf(const Json& raw) {
  if (!raw.IsList() || raw.Size() > models::kMaxDesignStands)
    Refuse("initial_stands: list of at most " + std::to_string(kMaxStands) + " expected");
  std::vector<DeckOperations::Parked> parked;
  std::unordered_set<std::string> seen;
  for (const Json& item : raw.AsList()) {
    const std::string field = Indexed("initial_stands", parked.size());
    const Json* const stand = item.Find("stand");
    if (!stand || !stand->IsText() || stand->AsText().empty() || CharacterCount(stand->AsText()) > kStandIdMaxLength)
      Refuse(field + ".stand: a stand id expected");
    if (!seen.insert(stand->AsText()).second) Refuse(field + ".stand: '" + stand->AsText() + "' is listed twice");
    DeckOperations::Parked place{stand->AsText(), 0.0};
    Fields(item, field + ".").Read("ready_s", 0, kLongestReadyS, place.ready_s);
    parked.push_back(std::move(place));
  }
  return parked;
}

// Nothing at all, an empty text, 0 and false count as an empty object.
[[nodiscard]] const Json& ObjectOf(const Json& raw, const char* what) {
  static const Json kEmpty = Json::Object();
  if (!raw.Truthy()) return kEmpty;
  if (!raw.IsRecord()) Refuse(std::string(what) + ": object expected");
  return raw;
}

template <typename Options, typename Rule>
[[nodiscard]] std::string_view NameIn(const Options& options, Rule rule) {
  return options[static_cast<std::size_t>(rule)].id;
}

template <typename Options>
[[nodiscard]] Json ChoicesOf(const Options& options) {
  Json::List choices;
  for (const auto& option : options) choices.push_back(Json::Object({{"id", option.id}, {"label", option.label}}));
  return choices;
}

}  // namespace

const std::array<DeckRuleOption<DeckPriority>, 3>& DeckPriorityOptions() {
  static constexpr std::array<DeckRuleOption<DeckPriority>, 3> kOptions{{
      {DeckPriority::kArrivalFirst, "arrival_first", "도착 우선"},
      {DeckPriority::kDepartureFirst, "departure_first", "출발 우선"},
      {DeckPriority::kFirstAsked, "fifo", "먼저 요청한 순서"},
  }};
  return kOptions;
}

const std::array<DeckRuleOption<GroundRule>, 2>& GroundRuleOptions() {
  static constexpr std::array<DeckRuleOption<GroundRule>, 2> kOptions{{
      {GroundRule::kOnePerLink, "one_per_link", "링크와 교차점마다 한 대"},
      {GroundRule::kOneAtATime, "one_at_a_time", "지상 이동은 한 대씩"},
  }};
  return kOptions;
}

const std::array<DeckRuleOption<FatoRule>, 2>& FatoRuleOptions() {
  static constexpr std::array<DeckRuleOption<FatoRule>, 2> kOptions{{
      {FatoRule::kIndependent, "independent", "FATO마다 따로"},
      {FatoRule::kOneAtATime, "one_at_a_time", "한 번에 한 FATO만"},
  }};
  return kOptions;
}

std::vector<TurnaroundStep> DefaultTurnaround() {
  return {{"deboard", "하기", 120.0, false},
          {"check", "점검", 60.0, false},
          {"charge", "충전", 600.0, true},
          {"board", "탑승", 180.0, false}};
}

DeckOperations DeckOperations::Validated(const Json& given) {
  const Json& raw = ObjectOf(given, "operations");
  const Fields fields(raw);
  DeckOperations operations;
  if (const Json* const steps = raw.Find("turnaround")) {
    if (!steps->IsList() || steps->AsList().empty() || steps->Size() > kMaxTurnaroundSteps)
      Refuse("turnaround: 1 to " + std::to_string(kMaxTurnaroundSteps) + " steps expected");
    operations.turnaround.clear();
    for (const Json& step : steps->AsList()) operations.turnaround.push_back(StepOf(step, operations.turnaround.size()));
  }
  operations.initial_aircraft = fields.Whole("initial_aircraft", 0, kMaxStands, operations.initial_aircraft);
  operations.seats = fields.Whole("seats", 1, kMaxSeats, operations.seats);
  if (const Json* const stands = fields.Given("initial_stands")) {
    operations.initial_stands = ParkedOf(*stands);
    operations.initial_aircraft = static_cast<int>(operations.initial_stands->size());
  }
  fields.Read("hours", kHoursRange.low, kHoursRange.high, operations.hours);
  fields.Read("landing_s", 5, 900, operations.landing_s);
  fields.Read("takeoff_s", 5, 900, operations.takeoff_s);
  fields.Read("fato_buffer_s", 0, 600, operations.fato_buffer_s);
  fields.Read("stand_buffer_s", 0, 600, operations.stand_buffer_s);
  fields.Read("taxi_speed_mps", 0.2, 15, operations.taxi_speed_mps);
  fields.Choose("priority", DeckPriorityOptions(), operations.priority);
  // Older saved studies used an unrestricted taxi network.
  if (const Json* const rule = raw.Find("ground_rule"); !(rule && rule->IsText() && rule->AsText() == "free"))
    fields.Choose("ground_rule", GroundRuleOptions(), operations.ground_rule);
  fields.Choose("fato_rule", FatoRuleOptions(), operations.fato_rule);
  fields.Read("initial_ready_s", 0, kLongestReadyS, operations.initial_ready_s);
  fields.Read("departure_hold_s", 0, 3600, operations.departure_hold_s);
  operations.max_hold_s = fields.RealIf("max_hold_s", 0, 14400);
  operations.demand_per_hour = fields.RealIf("demand_per_hour", 0.1, 600);
  fields.Read("load_factor", 0, 1, operations.load_factor);
  return operations;
}

Json DeckOperations::ToRecord() const {
  Json::List steps;
  for (const TurnaroundStep& step : turnaround)
    steps.push_back(
        Json::Object({{"id", step.id}, {"label", step.label}, {"seconds", step.seconds}, {"charger", step.charger}}));
  Json parked;
  if (initial_stands) {
    parked = Json::Array();
    for (const Parked& place : *initial_stands)
      parked.Append(Json::Object({{"stand", place.stand}, {"ready_s", place.ready_s}}));
  }
  return Json::Object({{"hours", hours},
                       {"turnaround", std::move(steps)},
                       {"landing_s", landing_s},
                       {"takeoff_s", takeoff_s},
                       {"fato_buffer_s", fato_buffer_s},
                       {"stand_buffer_s", stand_buffer_s},
                       {"taxi_speed_mps", taxi_speed_mps},
                       {"priority", NameIn(DeckPriorityOptions(), priority)},
                       {"ground_rule", NameIn(GroundRuleOptions(), ground_rule)},
                       {"fato_rule", NameIn(FatoRuleOptions(), fato_rule)},
                       {"initial_aircraft", initial_aircraft},
                       {"initial_ready_s", initial_ready_s},
                       {"initial_stands", std::move(parked)},
                       {"departure_hold_s", departure_hold_s},
                       {"max_hold_s", OrNull(max_hold_s)},
                       {"demand_per_hour", OrNull(demand_per_hour)},
                       {"seats", seats},
                       {"load_factor", load_factor}});
}

bool DeckOperations::Charges() const {
  for (const TurnaroundStep& step : turnaround)
    if (step.charger && step.seconds > 0) return true;
  return false;
}

DeckFees DeckFees::Validated(const Json& given) {
  const Json& raw = ObjectOf(given, "fees");
  DeckFees fees;
  if (const Json* const currency = raw.Find("currency")) {
    if (!currency->IsText() || currency->AsText().empty() || CharacterCount(currency->AsText()) > kCurrencyMaxLength)
      Refuse("fees.currency: short text expected");
    fees.currency = currency->AsText();
  }
  const Fields fields(raw, "fees.");
  fields.Read("landing_fee", 0, kHighestFee, fees.landing_fee);
  fields.Read("parking_fee_per_min", 0, kHighestFee, fees.parking_fee_per_min);
  fields.Read("parking_free_min", 0, kHighestFee, fees.parking_free_min);
  fields.Read("charging_price_per_kwh", 0, kHighestFee, fees.charging_price_per_kwh);
  fields.Read("energy_per_turn_kwh", 0, kHighestFee, fees.energy_per_turn_kwh);
  fields.Read("passenger_fee", 0, kHighestFee, fees.passenger_fee);
  return fees;
}

Json DeckFees::ToRecord() const {
  return Json::Object({{"currency", currency},
                       {"landing_fee", landing_fee},
                       {"parking_fee_per_min", parking_fee_per_min},
                       {"parking_free_min", parking_free_min},
                       {"charging_price_per_kwh", charging_price_per_kwh},
                       {"energy_per_turn_kwh", energy_per_turn_kwh},
                       {"passenger_fee", passenger_fee}});
}

Json CapacityOptions() {
  return Json::Object(
      {{"schema_version", kCapacitySchemaVersion},
       {"operations", DeckOperations().ToRecord()},
       {"fees", DeckFees().ToRecord()},
       {"priorities", ChoicesOf(DeckPriorityOptions())},
       {"ground_rules", ChoicesOf(GroundRuleOptions())},
       {"fato_rules", ChoicesOf(FatoRuleOptions())},
       {"limits",
        Json::Object({{"turnaround_steps", kMaxTurnaroundSteps},
                      {"hours", Json::Array({static_cast<int>(kHoursRange.low), static_cast<int>(kHoursRange.high)})}})}});
}

}  // namespace aerodt::engine::simulation
