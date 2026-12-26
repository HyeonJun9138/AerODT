#include "aerodt/models/terminal_design.hpp"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <stdexcept>
#include <unordered_set>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"
#include "option_names.hpp"

namespace aerodt::models {

using foundation::numeric::FloorModulo;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::numeric::ShortestText;
using foundation::numeric::Sum;
using foundation::records::Json;
using foundation::records::Number;
using foundation::records::OrNull;

namespace {

constexpr int kSchemaVersion = 1;
constexpr std::size_t kNameMaxLength = 80;
constexpr std::size_t kIdMaxLength = 24;

constexpr FacilitySeat kTableSeats[] = {{{0.0, 0.481}, 180.0}, {{0.52, -0.419}, 300.0}, {{-0.52, -0.419}, 60.0}};
constexpr FacilitySeat kLoungeRowSeats[] = {
    {{-1.24, 0.09}, 0.0}, {{-0.62, 0.09}, 0.0}, {{0.0, 0.09}, 0.0}, {{0.62, 0.09}, 0.0}, {{1.24, 0.09}, 0.0}};
constexpr FacilitySeat kSofaSeats[] = {{{-0.6, 0.1}, 0.0}, {{0.0, 0.1}, 0.0}, {{0.6, 0.1}, 0.0}};

struct ScreeningOption {
  std::string_view id;
  std::string_view label;
};
constexpr std::array<ScreeningOption, 2> kScreeningOrders{{
    // by ScreeningOrder
    {"after_amenities", "식음과 상점 뒤에 보안 검색 (연구의 동선)"},
    {"before_amenities", "보안 검색 뒤에 식음과 상점 (공항식)"},
}};

// The amounts of money by their names, with how far each may go.
struct NamedAmount {
  const char* name;
  double TerminalEconomics::* value;
  Number high;
};
constexpr NamedAmount kAmounts[] = {
    {"fnb_spend", &TerminalEconomics::fnb_spend, 1e7},
    {"shop_buy_share", &TerminalEconomics::shop_buy_share, 1},
    {"shop_spend", &TerminalEconomics::shop_spend, 1e7},
    {"staff_per_hour", &TerminalEconomics::staff_per_hour, 1e7},
    {"kiosk_per_hour", &TerminalEconomics::kiosk_per_hour, 1e7},
    {"satisfied_wait_min", &TerminalEconomics::satisfied_wait_min, 1e7},
};

[[noreturn]] void Refuse(std::string reason) { throw std::invalid_argument(std::move(reason)); }

// ---------------------------------------------------------------------------------------- reading an input

[[nodiscard]] std::string BoundText(const Number& bound) {
  return bound.IsWhole() ? std::to_string(static_cast<long long>(bound.Real())) : ShortestText(bound.Real());
}

[[nodiscard]] bool IsGiven(const Json* value) { return value && !value->IsNull(); }

[[nodiscard]] double NumberOf(const Json* given, const std::string& field, Number low, Number high,
                              std::optional<double> otherwise = std::nullopt) {
  if (!IsGiven(given) && otherwise) return *otherwise;
  if (!IsGiven(given) || !given->IsNumber() || !std::isfinite(given->AsReal())) Refuse(field + ": number expected");
  const double value = given->AsReal();
  if (!(low <= value && value <= high)) Refuse(field + ": from " + BoundText(low) + " to " + BoundText(high));
  return value;
}

[[nodiscard]] int WholeOf(const Json* given, const std::string& field, int low, int high, int otherwise) {
  if (!IsGiven(given)) return otherwise;
  if (!given->IsInteger() || given->AsInteger() < low || given->AsInteger() > high)
    Refuse(field + ": whole number from " + std::to_string(low) + " to " + std::to_string(high));
  return static_cast<int>(given->AsInteger());
}

[[nodiscard]] Spread SpreadOf(const Json* given, const std::string& field, Number low, Number high, const Spread& otherwise) {
  if (!IsGiven(given)) return otherwise;
  if (!given->IsList() || given->Size() != 2) Refuse(field + ": [mean, deviation] expected");
  const double mean = NumberOf(&given->At(0), field + "[0]", low, high);
  return {mean, NumberOf(&given->At(1), field + "[1]", 0.0, high)};
}

[[nodiscard]] const FacilitySpec* SpecNamed(const Json* id) {
  if (!id || !id->IsText()) return nullptr;
  const auto& specs = FacilitySpecs();
  const auto found =
      std::find_if(specs.begin(), specs.end(), [&](const FacilitySpec& spec) { return spec.id == id->AsText(); });
  return found == specs.end() ? nullptr : &*found;
}

[[nodiscard]] bool TakesTime(FacilityRole role) {
  return role == FacilityRole::kServer || role == FacilityRole::kDwell || role == FacilityRole::kGate;
}

[[nodiscard]] Facility FacilityOf(const Json& item, const std::string& field, double width, double depth,
                                  std::unordered_set<std::string>& seen,
                                  const std::optional<std::vector<std::string>>& stands) {
  if (!item.IsRecord()) Refuse(field + ": object expected");
  const FacilitySpec* const spec = SpecNamed(item.Find("kind"));
  if (!spec) Refuse(field + ".kind: one of " + NamesOf(FacilitySpecs()));
  const Json* const id = item.Find("id");
  if (!id || !id->IsText() || id->AsText().empty() || foundation::text::CharacterCount(id->AsText()) > kIdMaxLength ||
      !seen.insert(id->AsText()).second)
    Refuse(field + ".id: a unique name of 1-24 characters");
  Facility facility;
  facility.id = id->AsText();
  facility.kind = spec->kind;
  const double x = RoundToDigits(NumberOf(item.Find("x"), field + ".x", -width / 2, width / 2), 2);
  const double y = RoundToDigits(NumberOf(item.Find("y"), field + ".y", -depth / 2, depth / 2), 2);
  facility.at = {x, y};
  facility.heading_deg =
      RoundToDigits(FloorModulo(NumberOf(item.Find("heading_deg"), field + ".heading_deg", -360, 360, 0.0), 360.0), 1);
  if (TakesTime(spec->role)) {
    if (spec->service_s)
      facility.service_s = SpreadOf(item.Find("service_s"), field + ".service_s", 0.5, 3600.0, *spec->service_s);
    facility.servers = WholeOf(item.Find("servers"), field + ".servers", 1, 24, spec->servers.value_or(1));
  }
  if (spec->role == FacilityRole::kDwell)
    facility.standing = WholeOf(item.Find("standing"), field + ".standing", 0, 400, *spec->standing);
  if (const Json* const stand = item.Find("stand"); spec->kind == FacilityKind::kGate && IsGiven(stand)) {
    if (!stand->IsText() || (stands && std::find(stands->begin(), stands->end(), stand->AsText()) == stands->end()))
      Refuse(field + ".stand: one of the deck's stands, or none");
    facility.stand = stand->AsText();
  }
  return facility;
}

// The part `name` of what was given; an empty one when it is missing or empty.
[[nodiscard]] Json PartOf(const Json& raw, const char* name) {
  const Json* const part = raw.Find(name);
  if (!part || !part->Truthy()) return Json::Object();
  if (!part->IsRecord()) Refuse(std::string(name) + ": object expected");
  return *part;
}

[[nodiscard]] PassengerHabits HabitsOf(const Json& given) {
  PassengerHabits habits;
  if (const Json* const order = given.Find("screening")) {
    const auto known = std::find_if(kScreeningOrders.begin(), kScreeningOrders.end(), [&](const ScreeningOption& option) {
      return order->IsText() && order->AsText() == option.id;
    });
    if (known == kScreeningOrders.end()) Refuse("passengers.screening: one of " + NamesOf(kScreeningOrders));
    habits.screening = static_cast<ScreeningOrder>(known - kScreeningOrders.begin());
  }
  const auto number = [&](const char* name, double& value, Number low, Number high) {
    value = NumberOf(given.Find(name), std::string("passengers.") + name, low, high, value);
  };
  const auto spread = [&](const char* name, Spread& value, Number high) {
    value = SpreadOf(given.Find(name), std::string("passengers.") + name, 0, high, value);
  };
  spread("arrive_before_min", habits.arrive_before_min, 240);
  number("kiosk_share", habits.kiosk_share, 0, 1);
  number("fnb_share", habits.fnb_share, 0, 1);
  spread("fnb_min", habits.fnb_min, 180);
  number("shop_share", habits.shop_share, 0, 1);
  spread("shop_min", habits.shop_min, 180);
  number("restroom_share", habits.restroom_share, 0, 1);
  spread("restroom_min", habits.restroom_min, 60);
  number("arrival_restroom_share", habits.arrival_restroom_share, 0, 1);
  number("boarding_call_min", habits.boarding_call_min, 1, 60);
  number("walk_mps", habits.walk_mps, 0.5, 2.5);
  number("deck_walk_s", habits.deck_walk_s, 0, 900);
  return habits;
}

[[nodiscard]] CongestionMeasure CongestionOf(const Json& given) {
  CongestionMeasure measure;
  if (const Json* const weights = given.Find("weights")) {
    if (!weights->IsList() || weights->Size() != measure.weights.size()) Refuse("congestion.weights: three numbers expected");
    for (std::size_t k = 0; k < measure.weights.size(); ++k)
      measure.weights[k] = NumberOf(&weights->At(k), "congestion.weights[" + std::to_string(k) + "]", 0, 1);
  }
  const double total = Sum(measure.weights);
  if (total <= 0) Refuse("congestion.weights: at least one above zero");
  for (double& weight : measure.weights) weight = RoundToDigits(weight / total, 4);
  const auto number = [&](const char* name, double& value, Number low, Number high) {
    value = NumberOf(given.Find(name), std::string("congestion.") + name, low, high, value);
  };
  number("very_congested", measure.very_congested, 0.05, 1);
  number("space_per_person_m2", measure.space_per_person_m2, 0.5, 30);
  number("bin_s", measure.bin_s, 10, 900);
  return measure;
}

// --------------------------------------------------------------------------------------------------- records

[[nodiscard]] Json Of(const Spread& spread) { return Json::Array({spread.mean, spread.deviation}); }
[[nodiscard]] Json Of(const FloorPoint& point) { return Json::Array({point[0], point[1]}); }

[[nodiscard]] Json RecordOf(const PassengerHabits& habits) {
  return Json::Object({
      {"arrive_before_min", Of(habits.arrive_before_min)},
      {"kiosk_share", habits.kiosk_share},
      {"fnb_share", habits.fnb_share},
      {"fnb_min", Of(habits.fnb_min)},
      {"shop_share", habits.shop_share},
      {"shop_min", Of(habits.shop_min)},
      {"restroom_share", habits.restroom_share},
      {"restroom_min", Of(habits.restroom_min)},
      {"arrival_restroom_share", habits.arrival_restroom_share},
      {"boarding_call_min", habits.boarding_call_min},
      {"screening", kScreeningOrders[static_cast<std::size_t>(habits.screening)].id},
      {"walk_mps", habits.walk_mps},
      {"deck_walk_s", habits.deck_walk_s},
  });
}

[[nodiscard]] Json RecordOf(const TerminalEconomics& economics) {
  Json::Record record;
  for (const NamedAmount& amount : kAmounts) record.Append(amount.name, economics.*amount.value);
  return record;
}

[[nodiscard]] Json RecordOf(const CongestionMeasure& measure) {
  return Json::Object({{"weights", Json::Array({measure.weights[0], measure.weights[1], measure.weights[2]})},
                       {"very_congested", measure.very_congested},
                       {"space_per_person_m2", measure.space_per_person_m2},
                       {"bin_s", measure.bin_s}});
}

}  // namespace

// ------------------------------------------------------------------------------------------- the facilities

const std::array<FacilitySpec, kFacilityKinds>& FacilitySpecs() {
  using Kind = FacilityKind;
  using Role = FacilityRole;
  using Area = TerminalArea;
  constexpr FloorPoint kForward{0.0, 1.0};
  static const std::array<FacilitySpec, kFacilityKinds> kSpecs{{
      {.kind = Kind::kEntrance,
       .id = "entrance",
       .label = "출입구",
       .size_m = {4.0, 0.6},
       .height_m = 3.0,
       .role = Role::kSource,
       .service = FloorPoint{0.0, 1.2},
       .queue = kForward},
      {.kind = Kind::kExit,
       .id = "exit",
       .label = "도착 출구",
       .size_m = {3.0, 0.6},
       .height_m = 3.0,
       .role = Role::kSink,
       .service = FloorPoint{0.0, 1.0},
       .queue = kForward},
      {.kind = Kind::kKiosk,
       .id = "kiosk",
       .label = "셀프 체크인",
       .size_m = {0.6, 0.55},
       .height_m = 1.601,
       .role = Role::kServer,
       .service = FloorPoint{0.0, 0.6},
       .queue = kForward,
       .area = Area::kCheckIn,
       .service_s = Spread{60.0, 20.0},
       .staffed = false},
      {.kind = Kind::kIdCheck,
       .id = "id_check",
       .label = "신분 확인",
       .size_m = {1.605, 0.897},
       .height_m = 1.153,
       .role = Role::kServer,
       .service = FloorPoint{-0.428, 0.747},
       .queue = kForward,
       .area = Area::kIdCheck,
       .service_s = Spread{23.8, 4.8},
       .staffed = true,
       .staff = FloorPoint{-0.428, -0.273}},
      {.kind = Kind::kSecurityLane,
       .id = "security_lane",
       .label = "보안 검색",
       .size_m = {1.535, 4.2},
       .height_m = 2.2,
       .role = Role::kServer,
       .service = FloorPoint{0.353, 0.5},
       .queue = kForward,
       .area = Area::kSecurity,
       .service_s = Spread{9.8, 2.0},
       .staffed = true,
       .through = FloorPoint{0.353, -2.7},
       .staff = FloorPoint{-1.002, -0.25}},
      {.kind = Kind::kCafeCounter,
       .id = "cafe_counter",
       .label = "카페와 식당",
       .size_m = {3.2, 0.94},
       .height_m = 2.4,
       .role = Role::kDwell,
       .service = FloorPoint{1.3, 0.82},
       .queue = kForward,
       .area = Area::kFood,
       .service_s = Spread{45.0, 15.0},
       .staffed = true,
       .standing = 6,
       .staff = FloorPoint{1.3, -0.48}},
      {.kind = Kind::kTableSet,
       .id = "table_set",
       .label = "테이블",
       .size_m = {1.606, 1.404},
       .height_m = 0.802,
       .role = Role::kSeats,
       .seats = kTableSeats},
      {.kind = Kind::kShop,
       .id = "shop",
       .label = "상점",
       .size_m = {4.006, 3.003},
       .height_m = 2.6,
       .role = Role::kDwell,
       .service = FloorPoint{0.75, 0.598},
       .queue = FloorPoint{0.0, -1.0},
       .area = Area::kShop,
       .service_s = Spread{30.0, 10.0},
       .staffed = true,
       .standing = 10,
       .staff = FloorPoint{1.72, 0.598}},
      {.kind = Kind::kRestroom,
       .id = "restroom",
       .label = "화장실",
       .size_m = {5.014, 4.017},
       .height_m = 2.8,
       .role = Role::kDwell,
       .service = FloorPoint{0.0, 2.298},
       .queue = kForward,
       .area = Area::kRestroom,
       .staffed = false,
       .standing = 8,
       .servers = 6},
      {.kind = Kind::kLoungeSeats,
       .id = "lounge_seats",
       .label = "라운지 좌석",
       .size_m = {3.155, 0.66},
       .height_m = 0.829,
       .role = Role::kSeats,
       .seats = kLoungeRowSeats},
      {.kind = Kind::kSofa,
       .id = "sofa",
       .label = "소파",
       .size_m = {2.2, 0.86},
       .height_m = 0.812,
       .role = Role::kSeats,
       .seats = kSofaSeats},
      {.kind = Kind::kGate,
       .id = "gate",
       .label = "탑승구",
       .size_m = {3.0, 1.09},
       .height_m = 2.8,
       .role = Role::kGate,
       .service = FloorPoint{-0.3, 0.605},
       .queue = kForward,
       .area = Area::kLounge,
       .service_s = Spread{5.0, 1.0},
       .staffed = true,
       .staff = FloorPoint{-1.1, -0.215}},
      {.kind = Kind::kInfoBoard, .id = "info_board", .label = "운항 안내판", .size_m = {2.4, 0.4}, .height_m = 2.2},
      {.kind = Kind::kQueuePost, .id = "queue_post", .label = "줄 안내봉", .size_m = {0.35, 0.35}, .height_m = 1.0},
      {.kind = Kind::kPlant, .id = "plant", .label = "화분", .size_m = {0.824, 0.722}, .height_m = 1.294},
      {.kind = Kind::kBin, .id = "bin", .label = "분리수거함", .size_m = {0.5, 0.405}, .height_m = 0.9},
  }};
  return kSpecs;
}

const FacilitySpec& SpecOf(FacilityKind kind) { return FacilitySpecs()[static_cast<std::size_t>(kind)]; }

const char* NameOf(FacilityRole role) {
  constexpr const char* kNames[] = {"source", "sink", "server", "dwell", "seats", "gate", "decor"};
  return kNames[static_cast<std::size_t>(role)];
}

const TerminalAreaName& NameOf(TerminalArea area) {
  static constexpr std::array<TerminalAreaName, kTerminalAreas> kNames{{{"checkin", "체크인"},
                                                                        {"fnb", "식음"},
                                                                        {"shop", "상점"},
                                                                        {"restroom", "화장실"},
                                                                        {"id_check", "신분 확인"},
                                                                        {"security", "보안 검색"},
                                                                        {"lounge", "라운지"},
                                                                        {"arrivals", "도착"}}};
  return kNames[static_cast<std::size_t>(area)];
}

FloorPoint Facility::OnFloor(const FloorPoint& local) const {
  // The front looks to (sin h, cos h), its right is (cos h, -sin h).
  const double heading = Radians(heading_deg);
  const double c = std::cos(heading);
  const double s = std::sin(heading);
  return {at[0] + local[0] * c + local[1] * s, at[1] - local[0] * s + local[1] * c};
}

FloorRectangle Facility::Footprint() const {
  const auto [w, d] = Spec().size_m;
  const auto corner = [&](double sx, double sz) { return OnFloor({sx * w / 2, sz * d / 2}); };
  return {corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)};
}

FloorPoint Facility::ServicePoint() const {
  if (!Spec().service) Refuse("kind: nobody is served at a " + std::string(Spec().id));
  return OnFloor(*Spec().service);
}

FloorPoint Facility::QueueSlot(std::size_t index, double spacing_m) const {
  if (!Spec().service || !Spec().queue) Refuse("kind: nobody waits at a " + std::string(Spec().id));
  const auto [sx, sz] = *Spec().service;
  const auto [qx, qz] = *Spec().queue;
  const auto place = static_cast<double>(index + 1);
  return OnFloor({sx + qx * spacing_m * place, sz + qz * spacing_m * place});
}

Facility Facility::FromRecord(const Json& record) {
  Facility facility;
  const FacilitySpec* const spec = SpecNamed(&record.At("kind"));
  if (!spec) Refuse("kind: one of " + NamesOf(FacilitySpecs()));
  facility.kind = spec->kind;
  facility.id = record.TextIf("id").value_or("");
  facility.at = {record.At("x").AsReal(), record.At("y").AsReal()};
  facility.heading_deg = record.At("heading_deg").AsReal();
  if (const Json* const service = record.Find("service_s"); IsGiven(service))
    facility.service_s = Spread{service->At(0).AsReal(), service->At(1).AsReal()};
  if (const auto servers = record.IntegerIf("servers")) facility.servers = static_cast<int>(*servers);
  if (const auto standing = record.IntegerIf("standing")) facility.standing = static_cast<int>(*standing);
  facility.stand = record.TextIf("stand");
  return facility;
}

Json Facility::ToRecord() const {
  Json::Record record;
  record.Append("id", id);
  record.Append("kind", Spec().id);
  record.Append("x", at[0]);
  record.Append("y", at[1]);
  record.Append("heading_deg", heading_deg);
  if (service_s) record.Append("service_s", Of(*service_s));
  if (servers) record.Append("servers", *servers);
  if (standing) record.Append("standing", *standing);
  if (kind == FacilityKind::kGate) record.Append("stand", OrNull(stand));
  return record;
}

// ------------------------------------------------------------------------------------------------ the floor

TerminalDesign TerminalDesign::Validated(const Json& raw, const std::optional<std::vector<std::string>>& stands) {
  if (!raw.IsRecord()) Refuse("terminal: object expected");
  TerminalDesign terminal;
  const Json floor = PartOf(raw, "floor");
  terminal.width_m = NumberOf(floor.Find("width_m"), "floor.width_m", 12.0, kFloorLimitM, terminal.width_m);
  terminal.depth_m = NumberOf(floor.Find("depth_m"), "floor.depth_m", 10.0, kFloorLimitM, terminal.depth_m);
  if (const Json* const items = raw.Find("facilities")) {
    if (!items->IsList() || items->Size() > kMaxFacilities)
      Refuse("facilities: list of at most " + std::to_string(kMaxFacilities) + " expected");
    std::unordered_set<std::string> seen;
    for (const Json& item : items->AsList())
      terminal.facilities.push_back(FacilityOf(item, "facilities[" + std::to_string(terminal.facilities.size()) + "]",
                                               terminal.width_m, terminal.depth_m, seen, stands));
  }
  terminal.passengers = HabitsOf(PartOf(raw, "passengers"));
  const Json money = PartOf(raw, "economics");
  for (const NamedAmount& amount : kAmounts) {
    double& value = terminal.economics.*amount.value;
    value = NumberOf(money.Find(amount.name), std::string("economics.") + amount.name, 0, amount.high, value);
  }
  terminal.congestion = CongestionOf(PartOf(raw, "congestion"));
  if (const Json* const name = raw.Find("name")) terminal.name = name->IsText() ? name->AsText() : std::string();
  terminal.name = std::string(foundation::text::Stripped(terminal.name));
  if (terminal.name.empty() || foundation::text::CharacterCount(terminal.name) > kNameMaxLength)
    Refuse("name: 1-80 characters expected");
  return terminal;
}

TerminalDesign TerminalDesign::FromRecord(const Json& record) {
  TerminalDesign terminal;
  terminal.name = record.TextOr("name", terminal.name);
  terminal.width_m = record.At("floor").At("width_m").AsReal();
  terminal.depth_m = record.At("floor").At("depth_m").AsReal();
  for (const Json& item : record.At("facilities").AsList()) terminal.facilities.push_back(Facility::FromRecord(item));
  terminal.passengers = HabitsOf(PartOf(record, "passengers"));
  const Json money = PartOf(record, "economics");
  for (const NamedAmount& amount : kAmounts)
    terminal.economics.*amount.value = money.RealOr(amount.name, terminal.economics.*amount.value);
  if (const Json congestion = PartOf(record, "congestion"); congestion.Truthy()) {
    CongestionMeasure& measure = terminal.congestion;
    if (const Json* const weights = congestion.Find("weights"))
      for (std::size_t k = 0; k < measure.weights.size(); ++k) measure.weights[k] = weights->At(k).AsReal();
    measure.very_congested = congestion.RealOr("very_congested", measure.very_congested);
    measure.space_per_person_m2 = congestion.RealOr("space_per_person_m2", measure.space_per_person_m2);
    measure.bin_s = congestion.RealOr("bin_s", measure.bin_s);
  }
  return terminal;
}

Json TerminalDesign::ToRecord() const {
  Json::List items;
  items.reserve(facilities.size());
  for (const Facility& facility : facilities) items.push_back(facility.ToRecord());
  return Json::Object({
      {"schema_version", kSchemaVersion},
      {"name", name},
      {"floor", Json::Object({{"width_m", width_m}, {"depth_m", depth_m}})},
      {"facilities", std::move(items)},
      {"passengers", RecordOf(passengers)},
      {"economics", RecordOf(economics)},
      {"congestion", RecordOf(congestion)},
  });
}

bool FacilitiesOverlap(const FloorRectangle& a, const FloorRectangle& b) {
  for (const FloorRectangle* const ring : {&a, &b}) {
    for (std::size_t i = 0; i < ring->size(); ++i) {
      const FloorPoint& p = (*ring)[i];
      const FloorPoint& q = (*ring)[(i + 1) % ring->size()];
      const FloorPoint axis{q[1] - p[1], p[0] - q[0]};
      const auto reach = [&](const FloorRectangle& shape) {
        FloorPoint range{axis[0] * shape[0][0] + axis[1] * shape[0][1], 0.0};
        range[1] = range[0];
        for (std::size_t k = 1; k < shape.size(); ++k) {
          const double at = axis[0] * shape[k][0] + axis[1] * shape[k][1];
          range = {MinOf(range[0], at), MaxOf(range[1], at)};
        }
        return range;
      };
      const FloorPoint first = reach(a);
      const FloorPoint second = reach(b);
      if (first[1] <= second[0] + 1e-6 || second[1] <= first[0] + 1e-6) return false;
    }
  }
  return true;
}

std::vector<DesignFinding> CheckTerminal(const TerminalDesign& terminal, std::span<const std::string> stands) {
  std::vector<DesignFinding> found;
  const auto has = [&](FacilityKind kind) {
    return std::any_of(terminal.facilities.begin(), terminal.facilities.end(),
                       [&](const Facility& item) { return item.kind == kind; });
  };
  for (const FacilityKind kind :
       {FacilityKind::kEntrance, FacilityKind::kIdCheck, FacilityKind::kSecurityLane, FacilityKind::kGate})
    if (!has(kind)) found.push_back({true, "missing", std::string(SpecOf(kind).label) + "이(가) 없습니다", {}});
  if (!has(FacilityKind::kExit)) found.push_back({false, "missing", "도착 출구가 없어 도착 여객은 출입구로 나갑니다", {}});
  const double half_w = terminal.width_m / 2;
  const double half_d = terminal.depth_m / 2;
  const FloorRectangle floor{{{-half_w, -half_d}, {half_w, -half_d}, {half_w, half_d}, {-half_w, half_d}}};
  std::vector<FloorRectangle> shapes;
  shapes.reserve(terminal.facilities.size());
  for (const Facility& item : terminal.facilities) shapes.push_back(item.Footprint());
  for (std::size_t i = 0; i < shapes.size(); ++i) {
    const std::string& id = terminal.facilities[i].id;
    const bool on_floor = std::all_of(shapes[i].begin(), shapes[i].end(), [&](const FloorPoint& p) {
      return RingContains(floor, p) || std::abs(std::abs(p[0]) - half_w) < 1e-6 || std::abs(std::abs(p[1]) - half_d) < 1e-6;
    });
    if (!on_floor) found.push_back({true, "outside", id + "이(가) 바닥 밖으로 나갑니다", {id}});
  }
  for (std::size_t i = 0; i < shapes.size(); ++i) {
    for (std::size_t k = i + 1; k < shapes.size(); ++k) {
      if (!FacilitiesOverlap(shapes[i], shapes[k])) continue;
      const std::string& first = terminal.facilities[i].id;
      const std::string& second = terminal.facilities[k].id;
      found.push_back({false, "overlap", first + "와(과) " + second + "이(가) 겹칩니다", {first, second}});
    }
  }
  std::string missing;
  for (const std::string& stand : stands) {
    const bool served = std::any_of(terminal.facilities.begin(), terminal.facilities.end(), [&](const Facility& item) {
      return item.kind == FacilityKind::kGate && item.stand && !item.stand->empty() && *item.stand == stand;
    });
    if (!served) missing += (missing.empty() ? "" : ", ") + stand;
  }
  if (has(FacilityKind::kGate) && !missing.empty())
    found.push_back({false, "gate", "탑승구가 정해지지 않은 주기장(" + missing + ")은 가장 가까운 탑승구를 씁니다", {}});
  return found;
}

Json TerminalOptions() {
  Json::List kinds, areas, screening;
  for (const FacilitySpec& spec : FacilitySpecs()) {
    Json::Record kind{{"id", spec.id},
                      {"label", spec.label},
                      {"role", NameOf(spec.role)},
                      {"size_m", Of(spec.size_m)},
                      {"height_m", spec.height_m}};
    if (spec.service_s) kind.Append("service_s", Of(*spec.service_s));
    if (!spec.seats.empty()) {
      Json::List seats;
      for (const FacilitySeat& seat : spec.seats) seats.push_back(Json::Array({seat.at[0], seat.at[1], seat.heading_deg}));
      kind.Append("seats", spec.seats.size());
      kind.Append("seats_m", std::move(seats));
    }
    if (spec.staff) kind.Append("staff_m", Of(*spec.staff));
    if (spec.area) kind.Append("area", NameOf(*spec.area).id);
    kinds.emplace_back(std::move(kind));
  }
  for (std::size_t area = 0; area < kTerminalAreas; ++area) {
    const TerminalAreaName& name = NameOf(static_cast<TerminalArea>(area));
    areas.push_back(Json::Object({{"id", name.id}, {"label", name.label}}));
  }
  for (const ScreeningOption& option : kScreeningOrders)
    screening.push_back(Json::Object({{"id", option.id}, {"label", option.label}}));
  return Json::Object({
      {"schema_version", kSchemaVersion},
      {"kinds", std::move(kinds)},
      {"areas", std::move(areas)},
      {"screening", std::move(screening)},
      {"passengers", RecordOf(PassengerHabits{})},
      {"economics", RecordOf(TerminalEconomics{})},
      {"congestion", RecordOf(CongestionMeasure{})},
      {"walk_mps", kTerminalWalkMps},
  });
}

}  // namespace aerodt::models
