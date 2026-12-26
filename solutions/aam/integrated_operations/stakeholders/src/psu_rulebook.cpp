#include "aerodt/solutions/aam/stakeholders/psu_rulebook.hpp"

#include <algorithm>
#include <unordered_set>
#include <utility>

#include "aerodt/foundation/records/field_checks.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/refusal.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::solutions::aam::stakeholders {

using engine::simulation::kTrafficActions;
using engine::simulation::kTrafficOrderKeys;
using engine::simulation::kTrafficSituations;
using engine::simulation::TrafficAction;
using engine::simulation::TrafficAnswer;
using engine::simulation::TrafficSituation;
using foundation::records::CheckedReal;
using foundation::records::Json;

namespace {

constexpr std::string_view kDefaultName = "새 규칙집";
constexpr std::string_view kOtherwise = "otherwise";
constexpr std::size_t kNameLimit = 80;
constexpr std::size_t kRuleIdLimit = 24;
constexpr double kDefaultWindowS = 120.0;
constexpr double kMaxWindowS = 1800;

struct SituationWords {
  const char* label;
  const char* ask;
};
constexpr std::array<SituationWords, kTrafficSituations.size()> kSituationWords{{
    {"이륙 FATO 점유", "이륙하려는 FATO를 다른 기체가 쓰고 있습니다"},
    {"도착 진입 혼잡", "예상 착륙 시각에 같은 도착 대기열의 다른 편이 이미 배정되어 있습니다"},
    {"항로 종간 간격", "같은 방향 선행기와 간격이 모자랍니다"},
    {"교차와 합류 충돌 예상", "다른 항로의 기체와 같은 지점을 가까이 지납니다"},
    {"착륙 FATO 점유", "도착할 때 착륙 FATO가 쓰이고 있습니다"},
    {"주기장 없음", "착륙해도 들어갈 주기장이 없습니다"},
    {"연착", "지연이 연착 기준을 넘었습니다"},
}};

// A number a person can set. Without a unit it is a yes or a no.
struct Setting {
  const char* label;
  const char* unit;
  int low;
  int high;
  int step;
};
struct ActionWords {
  const char* label;
  const char* note;
  std::optional<Setting> limit;
};
constexpr std::array<ActionWords, kTrafficActions.size()> kActionWords{{
    {"지상 대기", "출발을 늦춥니다", Setting{"지상 대기 한도", "초", 30, 7200, 30}},
    {"공중 대기", "앞 지점에서 기다립니다", Setting{"공중 대기 한도", "초", 20, 7200, 20}},
    {"착륙 후 FATO에서 대기", "착륙 전용 FATO를 계속 점유하고, 자리가 나면 주기장으로 이동합니다.",
     Setting{"FATO 대기 한도", "초", 1, 90, 1}},
    {"감속", "앞 구간을 천천히 납니다", Setting{"감속 한도", "%", 2, 40, 1}},
    {"다른 항로", "다음으로 빠른 항로로 바꿉니다", Setting{"늘어나는 시간 한도", "초", 30, 3600, 30}},
    {"다른 FATO", "같은 버티포트의 다른 FATO를 씁니다", std::nullopt},
    {"고도 변경", "다른 고도층으로 옮깁니다", std::nullopt},
    {"회항", "가까운 다른 버티포트에 내립니다", std::nullopt},
    {"결항", "이 편을 보내지 않습니다", std::nullopt},
    {"그대로 운항", "늦더라도 보냅니다", std::nullopt},
}};
struct FieldWords {
  const char* id;
  Setting range;
};
constexpr std::array<FieldWords, kRuleFieldCount> kFieldWords{{
    {"needed_s", {"필요한 대기", "초", 0, 7200, 10}},
    {"delay_s", {"쌓인 지연", "초", 0, 14400, 30}},
    {"held_s", {"이미 공중 대기한 시간", "초", 0, 7200, 10}},
    {"ground_wait_s", {"이미 지상 대기한 시간", "초", 0, 14400, 30}},
    {"reserve_s", {"남는 체공 여유", "초", 0, 36000, 60}},
    {"passengers", {"탑승객", "명", 0, 30, 1}},
    {"distance_km", {"비행 거리", "km", 0, 500, 1}},
    {"alternatives", {"남은 다른 항로", "개", 0, 8, 1}},
    {"hour", {"시각", "시", 0, 23, 1}},
    {"landing_only_fato", {"착륙 전용 FATO", nullptr, 0, 1, 1}},
}};
struct Word {
  const char* id;
  const char* label;
};
constexpr std::array<Word, 4> kComparisonWords{{{">=", "이상"}, {">", "초과"}, {"<", "미만"}, {"<=", "이하"}}};
constexpr std::array<const char*, kTrafficOrderKeys.size()> kOrderKeyLabels{"먼저 요청한 순", "탑승객 많은 순", "먼 거리 순"};

[[noreturn]] void Refuse(std::string reason) { throw foundation::text::Refusal(std::move(reason)); }

template <typename Items, typename Name>
[[nodiscard]] std::string OneOf(const Items& items, Name&& name) {
  std::string words;
  for (const auto& item : items) {
    if (!words.empty()) words += ", ";
    words += name(item);
  }
  return words;
}

// The place in a list of words that have an id.
template <typename Words>
[[nodiscard]] std::optional<std::size_t> PlaceOf(const Words& words, const Json* id) {
  if (id && id->IsText())
    for (std::size_t i = 0; i < words.size(); ++i)
      if (id->AsText() == words[i].id) return i;
  return std::nullopt;
}

// What is given under `key`, or an empty object for nothing and everything that counts as nothing.
[[nodiscard]] Json Given(const Json& raw, std::string_view key) {
  const Json* const value = raw.Find(key);
  return value && value->Truthy() ? *value : Json::Object();
}

[[nodiscard]] RuleOutcome OutcomeOf(const Json* raw, const std::string& field, TrafficSituation situation) {
  if (!raw || !raw->IsRecord()) Refuse(field + ": object expected");
  const auto allowed = engine::simulation::AllowedActions(situation);
  const Json* const name = raw->Find("action");
  const auto action = name && name->IsText() ? engine::simulation::TrafficActionNamed(name->AsText()) : std::nullopt;
  if (!action || !engine::simulation::IsAllowed(situation, *action))
    Refuse(field + ".action: one of " + OneOf(allowed, [](TrafficAction one) { return NameOf(one); }));
  RuleOutcome outcome{*action, std::nullopt};
  const auto& range = kActionWords[static_cast<std::size_t>(*action)].limit;
  if (const Json* const limit = raw->Find("limit"); range && limit && !limit->IsNull())
    outcome.limit = CheckedReal(*limit, field + ".limit", range->low, range->high);
  return outcome;
}

[[nodiscard]] RuleCondition ConditionOf(const Json& raw, const std::string& field) {
  const auto place = raw.IsRecord() ? PlaceOf(kFieldWords, raw.Find("field")) : std::nullopt;
  if (!place) Refuse(field + ".field: one of " + OneOf(kFieldWords, [](const FieldWords& one) { return one.id; }));
  const auto comparison = PlaceOf(kComparisonWords, raw.Find("op"));
  if (!comparison) Refuse(field + ".op: one of " + OneOf(kComparisonWords, [](const Word& one) { return one.id; }));
  const Setting& range = kFieldWords[*place].range;
  RuleCondition condition{static_cast<RuleField>(*place), static_cast<RuleComparison>(*comparison), 0.0};
  condition.value = CheckedReal(raw.Get("value"), field + ".value", range.low, range.high);
  const bool yes_or_no = !range.unit;
  if (yes_or_no && (condition.value != 1 || (condition.comparison != RuleComparison::kAtLeast &&
                                             condition.comparison != RuleComparison::kLessThan)))
    Refuse(field + ": expected yes (>= 1) or no (< 1)");
  return condition;
}

[[nodiscard]] SituationRules SituationOf(const Json& entry, const std::string& field, TrafficSituation situation) {
  if (!entry.IsRecord()) Refuse(field + ": object expected");
  const Json* const given = entry.Find("rules");
  const bool any = given && given->Truthy();
  if (any && (!given->IsList() || given->Size() > kMaxRules))
    Refuse(field + ".rules: at most " + std::to_string(kMaxRules) + " rules");
  SituationRules situation_rules;
  std::unordered_set<std::string> ids;
  for (std::size_t i = 0; any && i < given->Size(); ++i) {
    const Json& raw = given->At(i);
    const std::string here = field + ".rules[" + std::to_string(i) + "]";
    if (!raw.IsRecord()) Refuse(here + ": object expected");
    TrafficRule rule;
    const std::string id = foundation::records::LooseTextOf(raw, "id");
    rule.id = foundation::text::FirstCharacters(id.empty() ? "r" + std::to_string(i + 1) : id, kRuleIdLimit);
    if (rule.id == kOtherwise || !ids.insert(rule.id).second)
      Refuse(here + ".id: '" + rule.id + "' is used twice or reserved");
    const Json* const when = raw.Find("when");
    if (!when || !when->IsList() || when->Size() < 1 || when->Size() > kMaxConditions)
      Refuse(here + ".when: 1 to " + std::to_string(kMaxConditions) + " conditions");
    for (std::size_t c = 0; c < when->Size(); ++c)
      rule.when.push_back(ConditionOf(when->At(c), here + ".when[" + std::to_string(c) + "]"));
    rule.then = OutcomeOf(raw.Find("then"), here + ".then", situation);
    situation_rules.rules.push_back(std::move(rule));
  }
  const Json* const otherwise = entry.Find("otherwise");
  situation_rules.otherwise = otherwise && otherwise->Truthy()
                                  ? OutcomeOf(otherwise, field + ".otherwise", situation)
                                  : RuleOutcome{engine::simulation::AllowedActions(situation).front(), std::nullopt};
  return situation_rules;
}

[[nodiscard]] Json OutcomeRecord(const RuleOutcome& outcome) {
  Json record = Json::Object({{"action", NameOf(outcome.action)}});
  if (outcome.limit) record.Set("limit", *outcome.limit);
  return record;
}

void AppendRange(Json::Record& record, const Setting& setting) {
  if (setting.unit) {
    record.Append("unit", setting.unit);
  } else {
    record.Append("kind", "flag");
  }
  record.Append("min", setting.low);
  record.Append("max", setting.high);
  record.Append("step", setting.step);
}

// Situations that are not named do the first thing that is allowed.
constexpr const char* kTemplates = R"json([
{"id": "ground_first", "label": "지상 대기 우선", "line": "막히면 출발을 늦춥니다. 공중에서는 기다리지 않습니다",
 "rulebook": {"name": "지상 대기 우선", "situations": {
  "departure_fato": {"otherwise": {"action": "ground_wait"}},
  "in_trail": {"otherwise": {"action": "ground_wait"}},
  "crossing": {"otherwise": {"action": "ground_wait"}},
  "arrival_fato": {"otherwise": {"action": "ground_wait"}},
  "no_stand": {"otherwise": {"action": "ground_wait"}},
  "late": {"otherwise": {"action": "carry_on"}}}}},
{"id": "airborne", "label": "공중 흡수", "line": "제때 띄우고, 감속과 공중 대기로 맞춥니다",
 "rulebook": {"name": "공중 흡수", "situations": {
  "departure_fato": {"otherwise": {"action": "ground_wait"}},
  "in_trail": {"rules": [
    {"id": "slow", "when": [{"field": "needed_s", "op": "<", "value": 40}], "then": {"action": "slow_down", "limit": 15}}],
   "otherwise": {"action": "ground_wait"}},
  "crossing": {"rules": [
    {"id": "slow", "when": [{"field": "needed_s", "op": "<", "value": 40}], "then": {"action": "slow_down", "limit": 15}},
    {"id": "hold", "when": [{"field": "needed_s", "op": "<", "value": 120}], "then": {"action": "air_hold", "limit": 300}}],
   "otherwise": {"action": "ground_wait"}},
  "arrival_fato": {"rules": [
    {"id": "slow", "when": [{"field": "needed_s", "op": "<", "value": 30}], "then": {"action": "slow_down", "limit": 15}},
    {"id": "hold", "when": [{"field": "reserve_s", "op": ">=", "value": 900}], "then": {"action": "air_hold", "limit": 900}}],
   "otherwise": {"action": "ground_wait"}},
  "no_stand": {"rules": [
    {"id": "hold", "when": [{"field": "needed_s", "op": "<", "value": 180}, {"field": "reserve_s", "op": ">=", "value": 900}],
     "then": {"action": "air_hold", "limit": 600}}],
   "otherwise": {"action": "ground_wait"}},
  "late": {"otherwise": {"action": "carry_on"}}}}},
{"id": "flow", "label": "흐름 우선", "line": "다른 항로와 FATO를 먼저 찾고, 많이 늦은 편은 결항합니다",
 "rulebook": {"name": "흐름 우선", "order": {"key": "passengers"}, "situations": {
  "departure_fato": {"rules": [
    {"id": "pad", "when": [{"field": "needed_s", "op": ">=", "value": 45}], "then": {"action": "other_fato"}}],
   "otherwise": {"action": "ground_wait"}},
  "in_trail": {"rules": [
    {"id": "level", "when": [{"field": "needed_s", "op": ">=", "value": 30}], "then": {"action": "change_level"}},
    {"id": "route", "when": [{"field": "needed_s", "op": ">=", "value": 60}, {"field": "alternatives", "op": ">=", "value": 1}],
     "then": {"action": "reroute", "limit": 300}}],
   "otherwise": {"action": "ground_wait"}},
  "crossing": {"rules": [
    {"id": "level", "when": [{"field": "needed_s", "op": ">=", "value": 10}], "then": {"action": "change_level"}},
    {"id": "slow", "when": [{"field": "needed_s", "op": "<", "value": 40}], "then": {"action": "slow_down", "limit": 15}}],
   "otherwise": {"action": "ground_wait"}},
  "arrival_fato": {"rules": [
    {"id": "pad", "when": [{"field": "needed_s", "op": ">=", "value": 45}], "then": {"action": "other_fato"}},
    {"id": "hold", "when": [{"field": "needed_s", "op": "<", "value": 120}], "then": {"action": "air_hold", "limit": 600}}],
   "otherwise": {"action": "ground_wait"}},
  "no_stand": {"rules": [
    {"id": "divert", "when": [{"field": "needed_s", "op": ">=", "value": 900}], "then": {"action": "divert"}}],
   "otherwise": {"action": "ground_wait"}},
  "late": {"rules": [
    {"id": "drop", "when": [{"field": "delay_s", "op": ">=", "value": 1800}, {"field": "passengers", "op": "<", "value": 3}],
     "then": {"action": "cancel"}}],
   "otherwise": {"action": "carry_on"}}}}}
])json";

}  // namespace

std::string_view NameOf(RuleField field) { return kFieldWords[static_cast<std::size_t>(field)].id; }
std::string_view NameOf(RuleComparison comparison) { return kComparisonWords[static_cast<std::size_t>(comparison)].id; }

RuleFigures FiguresOf(const engine::simulation::TrafficFigures& figures) {
  return {figures.needed_s,
          figures.delay_s,
          figures.held_s,
          figures.ground_wait_s,
          figures.reserve_s,
          static_cast<double>(figures.passengers),
          figures.distance_km,
          static_cast<double>(figures.alternatives),
          static_cast<double>(figures.hour),
          figures.landing_only_fato ? 1.0 : 0.0};
}

bool RuleCondition::Holds(const RuleFigures& figures) const {
  const std::optional<double>& figure = figures[static_cast<std::size_t>(field)];
  if (!figure) return false;
  switch (comparison) {
    case RuleComparison::kAtLeast: return *figure >= value;
    case RuleComparison::kMoreThan: return *figure > value;
    case RuleComparison::kLessThan: return *figure < value;
    case RuleComparison::kAtMost: break;
  }
  return *figure <= value;
}

Rulebook Rulebook::Validated(const Json& raw) {
  if (!raw.IsRecord()) Refuse("rulebook: object expected");
  Rulebook book;
  const Json name = raw.Get("name", kDefaultName);
  if (name.IsText()) book.name = foundation::text::Stripped(name.AsText());
  if (book.name.empty() || foundation::text::CharacterCount(book.name) > kNameLimit)
    Refuse("name: 1-80 characters expected");
  const Json order = Given(raw, "order");
  const Json key = order.IsRecord() ? order.Get("key", "request") : Json();
  const auto order_key = key.IsText() ? engine::simulation::TrafficOrderKeyNamed(key.AsText()) : std::nullopt;
  if (!order_key) Refuse("order.key: one of " + OneOf(kTrafficOrderKeys, [](auto one) { return NameOf(one); }));
  book.order.key = *order_key;
  book.order.window_s = CheckedReal(order.Get("window_s", kDefaultWindowS), "order.window_s", 0, kMaxWindowS);
  const Json given = Given(raw, "situations");
  if (!given.IsRecord()) Refuse("situations: object expected");
  for (const TrafficSituation situation : kTrafficSituations) {
    const std::string situation_name(NameOf(situation));
    book.situations[static_cast<std::size_t>(situation)] =
        SituationOf(Given(given, situation_name), "situations." + situation_name, situation);
  }
  const auto stamp = [&](std::string_view field) {
    const Json* const value = raw.Find(field);
    return value && value->IsText() ? std::optional(value->AsText()) : std::nullopt;
  };
  book.stamps = {stamp("id"), stamp("created_at"), stamp("updated_at")};
  return book;
}

Json Rulebook::ToRecord() const {
  Json::Record situation_records;
  for (const TrafficSituation situation : kTrafficSituations) {
    const SituationRules& entry = Of(situation);
    Json::List rules;
    for (const TrafficRule& rule : entry.rules) {
      Json::List when;
      for (const RuleCondition& condition : rule.when)
        when.push_back(Json::Object(
            {{"field", NameOf(condition.field)}, {"op", NameOf(condition.comparison)}, {"value", condition.value}}));
      rules.push_back(Json::Object({{"id", rule.id}, {"when", std::move(when)}, {"then", OutcomeRecord(rule.then)}}));
    }
    situation_records.Append(std::string(NameOf(situation)),
                             Json::Object({{"rules", std::move(rules)}, {"otherwise", OutcomeRecord(entry.otherwise)}}));
  }
  Json record = Json::Object({{"schema_version", kRulebookSchemaVersion},
                              {"name", name},
                              {"order", Json::Object({{"key", NameOf(order.key)}, {"window_s", order.window_s}})},
                              {"situations", std::move(situation_records)}});
  if (stamps.id) record.Set("id", *stamps.id);
  if (stamps.created_at) record.Set("created_at", *stamps.created_at);
  if (stamps.updated_at) record.Set("updated_at", *stamps.updated_at);
  return record;
}

std::optional<TrafficAnswer> RulebookSeat::Answer(TrafficSituation situation, const RuleFigures& figures,
                                                  std::span<const std::string> refused) const {
  const auto was_refused = [&](std::string_view id) { return std::find(refused.begin(), refused.end(), id) != refused.end(); };
  const SituationRules& entry = rulebook_.Of(situation);
  for (const TrafficRule& rule : entry.rules) {
    const bool holds = std::all_of(rule.when.begin(), rule.when.end(),
                                   [&](const RuleCondition& condition) { return condition.Holds(figures); });
    if (holds && !was_refused(rule.id)) return TrafficAnswer{rule.id, rule.then.action, rule.then.limit};
  }
  if (was_refused(kOtherwise)) return std::nullopt;
  return TrafficAnswer{std::string(kOtherwise), entry.otherwise.action, entry.otherwise.limit};
}

Json RulebookTemplates() {
  static const Json kFilledIn = [] {
    Json templates = Json::Parse(kTemplates);
    for (Json& item : templates.AsList()) item.Set("rulebook", Rulebook::Validated(item.At("rulebook")).ToRecord());
    return templates;
  }();
  return kFilledIn;
}

Json RulebookOptions() {
  Json::List situations, actions, conditions, operators, order_keys;
  for (const TrafficSituation situation : kTrafficSituations) {
    const SituationWords& words = kSituationWords[static_cast<std::size_t>(situation)];
    Json::List allowed;
    for (const TrafficAction action : engine::simulation::AllowedActions(situation)) allowed.emplace_back(NameOf(action));
    situations.push_back(
        Json::Object({{"id", NameOf(situation)}, {"label", words.label}, {"ask", words.ask}, {"actions", std::move(allowed)}}));
  }
  for (const TrafficAction action : kTrafficActions) {
    const ActionWords& words = kActionWords[static_cast<std::size_t>(action)];
    Json limit;
    if (words.limit) {
      Json::Record range;
      range.Append("label", words.limit->label);
      AppendRange(range, *words.limit);
      limit = std::move(range);
    }
    actions.push_back(
        Json::Object({{"id", NameOf(action)}, {"label", words.label}, {"note", words.note}, {"limit", std::move(limit)}}));
  }
  for (const FieldWords& words : kFieldWords) {
    Json::Record condition;
    condition.Append("id", words.id);
    condition.Append("label", words.range.label);
    AppendRange(condition, words.range);
    conditions.emplace_back(std::move(condition));
  }
  for (const Word& words : kComparisonWords) operators.push_back(Json::Object({{"id", words.id}, {"label", words.label}}));
  for (std::size_t i = 0; i < kTrafficOrderKeys.size(); ++i)
    order_keys.push_back(Json::Object({{"id", NameOf(kTrafficOrderKeys[i])}, {"label", kOrderKeyLabels[i]}}));
  return Json::Object({{"schema_version", kRulebookSchemaVersion},
                       {"situations", std::move(situations)},
                       {"actions", std::move(actions)},
                       {"conditions", std::move(conditions)},
                       {"operators", std::move(operators)},
                       {"order_keys", std::move(order_keys)},
                       {"limits", Json::Object({{"rules", kMaxRules}, {"conditions", kMaxConditions}})},
                       {"templates", RulebookTemplates()}});
}

}  // namespace aerodt::solutions::aam::stakeholders
