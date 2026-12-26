#include "aerodt/models/vertiport_definition.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"
#include "option_names.hpp"

namespace aerodt::models {

using foundation::numeric::FloorModulo;
using foundation::numeric::ShortestText;
using foundation::records::Json;
using foundation::records::LooseReal;
using foundation::records::LooseTextOf;
using foundation::records::MissingField;
using foundation::records::Number;
using foundation::records::OrNull;
using foundation::text::CharacterCount;
using foundation::text::Stripped;
using foundation::text::WholeNumberIn;
using foundation::text::WordIn;

namespace {

constexpr std::string_view kRepresentativeRules[][2] = {
    {"fato_diameter", "1.5 D"},
    {"stand_diameter", "1.2 D"},
    {"tlof_diameter", "0.83 D"},
    {"safety_area", "0.25 D 또는 3 m"},
    {"taxiway_width", "착륙장치 폭의 2배 (미입력 시 0.35 D)"},
};

struct GroundReferenceOption {
  GroundReference reference;
  std::string_view id;
  std::string_view label;
  std::string_view description;
};
constexpr std::array<GroundReferenceOption, 4> kGroundReferences{{
    {GroundReference::kHighest, "highest", "최고 지면 (기본)", "판 아래 가장 높은 지면 위에 상면을 둔다"},
    {GroundReference::kMean, "mean", "평균 지면", "판 아래 지면의 평균 높이; 높은 쪽은 묻힌다"},
    {GroundReference::kLowest, "lowest", "최저 지면", "판 아래 가장 낮은 지면; 대부분 묻힌다"},
    {GroundReference::kManual, "manual", "직접 입력", "기준 고도(타원체 고도, m)를 직접 입력"},
}};

constexpr int kDefaultGates = 4;
constexpr std::size_t kNameMaxLength = 80;

[[noreturn]] void Refuse(std::string reason) { throw std::invalid_argument(std::move(reason)); }

template <typename Options>
[[nodiscard]] auto Named(const Options& options, std::string_view id) {
  return std::find_if(options.begin(), options.end(), [&](const auto& option) { return option.id == id; });
}

[[nodiscard]] std::string BoundText(const Number& bound) {
  return bound.IsWhole() ? std::to_string(bound.Whole()) : ShortestText(bound.Real());
}

// A word of the program that somebody chose, or the one that counts when nothing was chosen.
[[nodiscard]] std::string ChoiceOf(const Json& raw, std::string_view key, std::string_view otherwise) {
  const std::string chosen = LooseTextOf(raw, key);
  return WordIn(chosen.empty() ? otherwise : std::string_view(chosen));
}

// The number under `key`, also when it was written as a text; nothing when it was left out.
[[nodiscard]] std::optional<double> NumberOf(const Json& raw, const std::string& key, Number low, Number high) {
  const Json* const given = raw.Find(key);
  if (!given || given->IsNull() || (given->IsText() && given->AsText().empty())) return std::nullopt;
  const std::optional<double> value = LooseReal(*given);
  if (!value) Refuse(key + ": number expected");
  if (!std::isfinite(*value) || !(low <= *value && *value <= high))
    Refuse(key + ": must be between " + BoundText(low) + " and " + BoundText(high));
  return value;
}

[[nodiscard]] double RequiredNumberOf(const Json& raw, const std::string& key, Number low, Number high) {
  const std::optional<double> value = NumberOf(raw, key, low, high);
  if (!value) Refuse(key + ": required");
  return *value;
}

[[nodiscard]] int GatesOf(const Json& raw) {
  const Json given = raw.Get("gates", 1);
  std::optional<std::int64_t> gates;
  if (given.IsText()) {
    gates = WholeNumberIn(given.AsText());
  } else if (given.IsReal()) {
    const double real = given.AsReal();
    if (real > -1e9 && real < 1e9) gates = static_cast<std::int64_t>(real);
  } else if (given.IsInteger() || given.IsBool()) {
    gates = given.AsInteger();
  }
  if (!gates || *gates < 1 || *gates > kMaxGates) Refuse("gates: integer 1 to " + std::to_string(kMaxGates));
  return static_cast<int>(*gates);
}

[[nodiscard]] std::vector<FatoDefinition> FatosOf(const Json& raw, bool sided) {
  const Json* const given = raw.Find("fatos");
  const Json one_for_everything = Json::Array({Json::Object({{"role", "both"}})});
  const Json& list = given && !given->IsNull() ? *given : one_for_everything;
  if (!list.IsList() || list.Size() < 1 || list.Size() > kMaxFatos) Refuse("fatos: list of 1 to " + std::to_string(kMaxFatos));
  std::vector<FatoDefinition> fatos;
  for (const Json& item : list.AsList()) {
    const std::string number = std::to_string(fatos.size() + 1);
    const Json fato = item.IsRecord() ? item : Json::Object({{"role", item}});
    const auto role = PadRoleNamed(ChoiceOf(fato, "role", "both"));
    if (!role) Refuse("fatos[" + number + "].role: one of takeoff, landing, both");
    const auto side = Named(DeckSideOptions(), ChoiceOf(fato, "side", NameOf(DeckSide::kFront)));
    if (side == DeckSideOptions().end()) Refuse("fatos[" + number + "].side: one of " + NamesOf(DeckSideOptions()));
    // An arrangement that keeps its FATOs in the middle has no sides to offer, so a side chosen under another arrangement does
    // not linger.
    fatos.push_back({"F" + number, *role, sided ? side->side : DeckSide::kFront});
  }
  if (fatos.size() == 1) fatos.front().role = PadRole::kBoth;  // the only FATO must serve arrivals and departures
  return fatos;
}

[[nodiscard]] double TerminalHeightOf(const Json& raw, const std::string& key) {
  if (const Json* const given = raw.Find(key); given && given->IsBool()) Refuse(key + ": number expected");
  return NumberOf(raw, key, kTerminalHeightRangeM.low, kTerminalHeightRangeM.high).value_or(kDefaultTerminalHeightM);
}

[[nodiscard]] std::optional<std::string> TextUnder(const Json& raw, std::string_view key) {
  std::string text = LooseTextOf(raw, key);
  return text.empty() ? std::nullopt : std::optional(std::move(text));
}

[[nodiscard]] Json Pair(Json low, Json high) { return Json::Array({std::move(low), std::move(high)}); }

}  // namespace

const std::array<DeckPatternOption, 7>& DeckPatternOptions() {
  static constexpr std::array<DeckPatternOption, 7> kOptions{{
      {DeckPattern::kRow, "row", "가로 일렬", "게이트를 가로로 한 줄, 유도로 건너편에 FATO 열", true},
      {DeckPattern::kColumn, "column", "세로 일렬", "남북 유도로를 따라 게이트를 세로로, 끝에 FATO", true},
      {DeckPattern::kDouble, "double", "양옆 이중", "남북 유도로 양옆에 게이트를 번갈아 배치, 끝에 FATO", true},
      {DeckPattern::kFlank, "flank", "FATO 중앙", "FATO를 가운데 두고 게이트를 좌우 양옆에", false},
      {DeckPattern::kSplit, "split", "좌우 분기",
       "게이트를 좌우 두 무리로 나눠 유도로를 두 줄 두고 양 끝에서 이어 순환 경로를 만든다", true},
      {DeckPattern::kRadial, "radial", "원형 배치",
       "중앙에 FATO를 원으로 두고 순환 유도로를 돌린 뒤 그 바깥을 게이트가 둘러싼다", false},
      {DeckPattern::kCourt, "court", "중정 사각",
       "FATO를 가운데 두고 사각 순환 유도로를 돌린 뒤 네 변 바깥에 게이트를 둘러 세운다", false},
  }};
  return kOptions;
}

const DeckPatternOption& OptionOf(DeckPattern pattern) { return DeckPatternOptions()[static_cast<std::size_t>(pattern)]; }

const std::array<DeckSideOption, 4>& DeckSideOptions() {
  static constexpr std::array<DeckSideOption, 4> kOptions{{
      {DeckSide::kFront, "front", "앞 (진입면)"},
      {DeckSide::kBack, "back", "뒤"},
      {DeckSide::kLeft, "left", "왼쪽"},
      {DeckSide::kRight, "right", "오른쪽"},
  }};
  return kOptions;
}

std::string_view NameOf(DeckSide side) { return DeckSideOptions()[static_cast<std::size_t>(side)].id; }

std::string_view NameOf(PadRole role) {
  switch (role) {
    case PadRole::kNone:
      return "";
    case PadRole::kTakeoff:
      return "takeoff";
    case PadRole::kLanding:
      return "landing";
    case PadRole::kBoth:
      return "both";
  }
  return "";
}

std::optional<PadRole> PadRoleNamed(std::string_view name) {
  const auto found = std::find_if(kPadRoles.begin(), kPadRoles.end(), [&](PadRole role) { return NameOf(role) == name; });
  return found == kPadRoles.end() ? std::nullopt : std::optional(*found);
}

const std::array<VehicleClassOption, 4>& VehicleClassOptions() {
  static constexpr std::array<VehicleClassOption, 4> kOptions{{
      {VehicleClass::kSmall, "small", "소형 eVTOL (D 8 m)", 8.0, "2인승급 멀티콥터 규모"},
      {VehicleClass::kMedium, "medium", "중형 eVTOL (D 12 m)", 12.0, "4~5인승 틸트로터/리프트+크루즈 규모"},
      {VehicleClass::kLarge, "large", "대형 eVTOL (D 16 m)", 16.0, "6인승 이상 대형 기체 규모"},
      {VehicleClass::kCustom, "custom", "직접 입력", std::nullopt, "D값(외접원 지름)을 직접 입력"},
  }};
  return kOptions;
}

std::string_view NameOf(GroundReference reference) {
  const auto found = std::find_if(kGroundReferences.begin(), kGroundReferences.end(),
                                  [&](const GroundReferenceOption& option) { return option.reference == reference; });
  return found->id;
}

int CarrierCount(int gates) { return gates <= 3 ? 1 : gates <= 6 ? 2 : gates <= 12 ? 3 : 4; }

int CarrierCount(int gates, const Json& configured) {
  if (configured.IsNull()) return CarrierCount(gates);
  if (!configured.IsInteger() || configured.AsInteger() < 1 || configured.AsInteger() > gates)
    Refuse("carrier_count: expected an integer from 1 to the number of gates");
  return static_cast<int>(configured.AsInteger());
}

VertiportDefinition VertiportDefinition::Validated(const Json& raw) {
  if (!raw.IsRecord()) Refuse("definition: object expected");
  VertiportDefinition definition;
  definition.name = std::string(Stripped(LooseTextOf(raw, "name")));
  if (definition.name.empty() || CharacterCount(definition.name) > kNameMaxLength) Refuse("name: 1 to 80 characters");
  definition.latitude_deg = RequiredNumberOf(raw, "latitude", -90, 90);
  definition.longitude_deg = RequiredNumberOf(raw, "longitude", -180, 180);
  if (const auto altitude_m = NumberOf(raw, "altitude_m", -500, 10000)) definition.altitude_m = *altitude_m;
  if (const auto heading_deg = NumberOf(raw, "heading_deg", -360, 360))
    definition.heading_deg = FloorModulo(*heading_deg, 360.0);

  const auto pattern = Named(DeckPatternOptions(), ChoiceOf(raw, "pattern", OptionOf(DeckPattern::kRow).id));
  if (pattern == DeckPatternOptions().end()) Refuse("pattern: one of " + NamesOf(DeckPatternOptions()));
  definition.pattern = pattern->pattern;

  const std::string class_name = ChoiceOf(raw, "vehicle_class", "");
  auto vehicle_class = Named(VehicleClassOptions(), class_name);
  if (!class_name.empty() && vehicle_class == VehicleClassOptions().end())
    Refuse("vehicle_class: one of " + NamesOf(VehicleClassOptions()));
  const auto vehicle_d_m = NumberOf(raw, "vehicle_d_m", kVehicleDRangeM.low, kVehicleDRangeM.high);
  if (class_name.empty()) vehicle_class = Named(VehicleClassOptions(), vehicle_d_m ? "custom" : "medium");
  definition.vehicle_class = vehicle_class->vehicle_class;
  if (!vehicle_class->d_m && !vehicle_d_m) Refuse("vehicle_d_m: required for a custom vehicle class");
  definition.vehicle_d_m = vehicle_class->d_m ? *vehicle_class->d_m : *vehicle_d_m;
  definition.undercarriage_m = NumberOf(raw, "undercarriage_m", 0.5, kVehicleDRangeM.high);
  if (definition.undercarriage_m && *definition.undercarriage_m >= definition.vehicle_d_m)
    Refuse("undercarriage_m: must be smaller than vehicle_d_m");
  definition.platform_height_m = NumberOf(raw, "platform_height_m", kPlatformHeightRangeM.low, kPlatformHeightRangeM.high)
                                     .value_or(kDefaultPlatformHeightM);

  const auto reference = Named(kGroundReferences, ChoiceOf(raw, "ground_reference", NameOf(GroundReference::kHighest)));
  if (reference == kGroundReferences.end()) Refuse("ground_reference: one of " + NamesOf(kGroundReferences));
  definition.ground_reference = reference->reference;
  if (definition.ground_reference == GroundReference::kManual && !definition.altitude_m)
    Refuse("altitude_m: required when ground_reference is manual");

  definition.gates = GatesOf(raw);
  definition.fatos = FatosOf(raw, pattern->sided);
  definition.group = std::string(Stripped(LooseTextOf(raw, "group")));
  if (definition.group.empty()) definition.group = kDefaultGroup;
  if (CharacterCount(definition.group) > kGroupMaxLength)
    Refuse("group: 1 to " + std::to_string(kGroupMaxLength) + " characters");
  if (const Json* const carriers = raw.Find("carrier_count"); carriers && !carriers->IsNull())
    definition.carrier_count = CarrierCount(definition.gates, *carriers);
  definition.takeoff_height_m = TerminalHeightOf(raw, "takeoff_height_m");
  definition.landing_height_m = TerminalHeightOf(raw, "landing_height_m");
  definition.id = TextUnder(raw, "id");
  definition.created_at = TextUnder(raw, "created_at");
  definition.updated_at = TextUnder(raw, "updated_at");
  return definition;
}

VertiportDefinition VertiportDefinition::FromRecord(const Json& record) {
  VertiportDefinition definition;
  definition.vehicle_d_m = record.At("vehicle_d_m").AsReal();
  definition.undercarriage_m = record.RealIf("undercarriage_m");
  definition.heading_deg = record.At("heading_deg").AsReal();
  if (const Json* const name = record.Find("pattern")) {
    const auto pattern = Named(DeckPatternOptions(), name->AsText());
    if (pattern == DeckPatternOptions().end()) throw MissingField(name->AsText());
    definition.pattern = pattern->pattern;
  }
  definition.gates = static_cast<int>(record.At("gates").AsReal());
  for (const Json& stored : record.At("fatos").AsList()) {
    FatoDefinition fato{stored.At("id").AsText(), PadRole::kNone, DeckSide::kFront};
    const std::string& role = stored.At("role").AsText();
    const auto known = PadRoleNamed(role);
    if (!known) throw MissingField(role);
    fato.role = *known;
    if (const Json* const name = stored.Find("side")) {
      const auto side = Named(DeckSideOptions(), name->AsText());
      if (side == DeckSideOptions().end()) throw MissingField(name->AsText());
      fato.side = side->side;
    }
    definition.fatos.push_back(std::move(fato));
  }
  definition.latitude_deg = record.At("latitude").AsNumber();
  definition.longitude_deg = record.At("longitude").AsNumber();
  if (const Json* const altitude = record.Find("altitude_m"); altitude && !altitude->IsNull())
    definition.altitude_m = altitude->AsNumber();
  definition.platform_height_m = record.RealOr("platform_height_m", kDefaultPlatformHeightM);
  definition.takeoff_height_m = record.RealOr("takeoff_height_m", kDefaultTerminalHeightM);
  definition.landing_height_m = record.RealOr("landing_height_m", kDefaultTerminalHeightM);
  if (const Json* const name = record.Find("ground_reference")) {
    const auto reference = Named(kGroundReferences, name->AsText());
    if (reference == kGroundReferences.end()) throw MissingField(name->AsText());
    definition.ground_reference = reference->reference;
  }
  if (const auto carriers = record.IntegerIf("carrier_count")) definition.carrier_count = static_cast<int>(*carriers);
  const auto vehicle_class = Named(VehicleClassOptions(), record.TextOr("vehicle_class", "custom"));
  definition.vehicle_class =
      vehicle_class == VehicleClassOptions().end() ? VehicleClass::kCustom : vehicle_class->vehicle_class;
  definition.name = record.TextIf("name").value_or(std::string());
  definition.group = record.TextIf("group").value_or(std::string(kDefaultGroup));
  definition.id = record.TextIf("id");
  definition.created_at = record.TextIf("created_at");
  definition.updated_at = record.TextIf("updated_at");
  return definition;
}

Json VertiportDefinition::ToRecord() const {
  Json::List pads;
  pads.reserve(fatos.size());
  for (const FatoDefinition& fato : fatos)
    pads.push_back(Json::Object({{"id", fato.id}, {"role", NameOf(fato.role)}, {"side", NameOf(fato.side)}}));
  Json::Record record;
  record.Append("name", name);
  record.Append("group", group);
  record.Append("latitude", latitude_deg);
  record.Append("longitude", longitude_deg);
  record.Append("heading_deg", heading_deg);
  record.Append("pattern", OptionOf(pattern).id);
  record.Append("vehicle_class", VehicleClassOptions()[static_cast<std::size_t>(vehicle_class)].id);
  record.Append("vehicle_d_m", vehicle_d_m);
  record.Append("platform_height_m", platform_height_m);
  record.Append("ground_reference", NameOf(ground_reference));
  record.Append("gates", gates);
  record.Append("fatos", std::move(pads));
  if (undercarriage_m) record.Append("undercarriage_m", *undercarriage_m);
  if (carrier_count) record.Append("carrier_count", *carrier_count);
  record.Append("takeoff_height_m", takeoff_height_m);
  record.Append("landing_height_m", landing_height_m);
  if (altitude_m) record.Append("altitude_m", *altitude_m);
  if (id) record.Append("id", *id);
  if (created_at) record.Append("created_at", *created_at);
  if (updated_at) record.Append("updated_at", *updated_at);
  return record;
}

Json DefinitionOptions() {
  Json::List patterns, classes, roles, sides, references;
  for (const DeckPatternOption& option : DeckPatternOptions())
    patterns.push_back(Json::Object(
        {{"id", option.id}, {"label", option.label}, {"description", option.description}, {"fato_sides", option.sided}}));
  for (const VehicleClassOption& option : VehicleClassOptions())
    classes.push_back(Json::Object({{"id", option.id},
                                    {"label", option.label},
                                    {"d_m", OrNull(option.d_m)},
                                    {"description", option.description}}));
  for (const PadRole role : kPadRoles) roles.emplace_back(NameOf(role));
  for (const DeckSideOption& option : DeckSideOptions())
    sides.push_back(Json::Object({{"id", option.id}, {"label", option.label}}));
  for (const GroundReferenceOption& option : kGroundReferences)
    references.push_back(Json::Object({{"id", option.id}, {"label", option.label}, {"description", option.description}}));
  Json::Record rules;
  for (const auto& [name, rule] : kRepresentativeRules) rules.Append(std::string(name), rule);
  const Json heights = Pair(kTerminalHeightRangeM.low, kTerminalHeightRangeM.high);
  const auto whole = [](const AllowedRange& range) { return Pair(static_cast<int>(range.low), static_cast<int>(range.high)); };
  return Json::Object({
      {"patterns", std::move(patterns)},
      {"vehicle_classes", std::move(classes)},
      {"fato_roles", std::move(roles)},
      {"fato_sides", std::move(sides)},
      {"ground_references", std::move(references)},
      {"defaults", Json::Object({{"pattern", OptionOf(DeckPattern::kRow).id},
                                 {"vehicle_class", "medium"},
                                 {"group", kDefaultGroup},
                                 {"vehicle_d_m", *VehicleClassOptions()[static_cast<std::size_t>(VehicleClass::kMedium)].d_m},
                                 {"platform_height_m", kDefaultPlatformHeightM},
                                 {"ground_reference", NameOf(GroundReference::kHighest)},
                                 {"takeoff_height_m", kDefaultTerminalHeightM},
                                 {"landing_height_m", kDefaultTerminalHeightM},
                                 {"gates", kDefaultGates},
                                 {"fatos", 1}})},
      {"limits", Json::Object({{"gates", Pair(1, kMaxGates)},
                               {"fatos", Pair(1, kMaxFatos)},
                               {"takeoff_height_m", heights},
                               {"landing_height_m", heights},
                               {"group", Pair(1, kGroupMaxLength)},
                               {"vehicle_d_m", whole(kVehicleDRangeM)},
                               {"platform_height_m", whole(kPlatformHeightRangeM)}})},
      {"rules", std::move(rules)},
  });
}

}  // namespace aerodt::models
