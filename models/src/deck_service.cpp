#include "aerodt/models/deck_service.hpp"

#include <cmath>
#include <cstddef>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "deck_records.hpp"

namespace aerodt::models {

using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;

namespace {

constexpr double kBoardingGapM = 1.2;  // between the cabinet and the shelter

// The dimensions by the names they are reported under, in that order.
struct NamedDimension {
  const char* name;
  double DeckDimensions::* value;
};
constexpr NamedDimension kDimensions[] = {
    {"vehicle_d_m", &DeckDimensions::vehicle_d_m},           {"undercarriage_m", &DeckDimensions::undercarriage_m},
    {"fato_radius_m", &DeckDimensions::fato_radius_m},       {"tlof_radius_m", &DeckDimensions::tlof_radius_m},
    {"safety_margin_m", &DeckDimensions::safety_margin_m},   {"gate_radius_m", &DeckDimensions::gate_radius_m},
    {"taxiway_width_m", &DeckDimensions::taxiway_width_m},   {"gate_pitch_m", &DeckDimensions::gate_pitch_m},
    {"fato_pitch_m", &DeckDimensions::fato_pitch_m},         {"apron_offset_m", &DeckDimensions::apron_offset_m},
    {"fato_offset_m", &DeckDimensions::fato_offset_m},       {"platform_margin_m", &DeckDimensions::platform_margin_m},
    {"charger_radius_m", &DeckDimensions::charger_radius_m}, {"charger_size_m", &DeckDimensions::charger_size_m},
    {"charger_height_m", &DeckDimensions::charger_height_m}, {"charger_offset_m", &DeckDimensions::charger_offset_m},
};

[[nodiscard]] constexpr DeckPoint Opposite(const DeckPoint& direction) { return {-direction.x_m, -direction.y_m}; }

}  // namespace

DeckDimensions DeckDimensions::FromRecord(const Json& record) {
  DeckDimensions dimensions;
  for (const NamedDimension& item : kDimensions) dimensions.*item.value = record.RealIf(item.name).value_or(0.0);
  return dimensions;
}

Json DeckDimensions::ToRecord() const {
  Json::Record record;
  for (const NamedDimension& item : kDimensions) record.Append(item.name, this->*item.value);
  return record;
}

DeckDimensions DimensionsFor(double vehicle_d_m, std::optional<double> undercarriage_m) {
  const double d = vehicle_d_m;
  const double undercarriage = undercarriage_m && *undercarriage_m != 0 ? *undercarriage_m : 0.35 * d;
  const double safety = MaxOf(0.25 * d, 3.0);
  const double clearance = MaxOf(0.25 * d, 3.0);  // kept between paved elements
  const double taxiway = 2.0 * undercarriage;
  const double gate_radius = 0.6 * d;
  const double fato_radius = 0.75 * d;
  // Every stand is charged from a small cabinet beside it: a square building that fits inside charger_radius_m, standing clear
  // of the stand circle by more than the 2 m every pair of markings keeps apart, on the side the stand's taxi route does not
  // use.
  const double charger_radius = MaxOf(1.0, 0.14 * d);
  DeckDimensions dimensions{
      .vehicle_d_m = d,
      .undercarriage_m = undercarriage,
      .fato_radius_m = fato_radius,
      .tlof_radius_m = 0.415 * d,
      .safety_margin_m = safety,
      .gate_radius_m = gate_radius,
      .taxiway_width_m = taxiway,
      .gate_pitch_m = 2 * gate_radius + MaxOf(0.5 * d, 3.0),
      .fato_pitch_m = 2 * fato_radius + 2 * safety + d,
      .apron_offset_m = gate_radius + taxiway / 2 + clearance,
      .fato_offset_m = fato_radius + safety + taxiway / 2 + clearance,
      .platform_margin_m = safety + 2.0,
      .charger_radius_m = charger_radius,
      .charger_size_m = charger_radius * std::sqrt(2.0),
      .charger_height_m = MaxOf(2.2, 0.22 * d),
      .charger_offset_m = gate_radius + 2.5 + charger_radius,
  };
  for (const NamedDimension& item : kDimensions) dimensions.*item.value = RoundToDigits(dimensions.*item.value, 2);
  return dimensions;
}

// -------------------------------------------------------------------------------------------------- placing

EastNorth Rotated(const DeckPoint& point, double heading_deg) {
  const double angle = Radians(heading_deg);
  return {point.x_m * std::cos(angle) + point.y_m * std::sin(angle),
          -point.x_m * std::sin(angle) + point.y_m * std::cos(angle)};
}

double BearingOf(const DeckPoint& direction, double heading_deg) {
  const EastNorth turned = Rotated(direction, heading_deg);
  return RoundToDigits(FloorModulo(Degrees(std::atan2(turned.east_m, turned.north_m)), 360.0), 3);
}

DeckPlacement::DeckPlacement(const DeckPoint& middle, double heading_deg)
    : turned_(true), middle_(middle), heading_deg_(heading_deg) {}

EastNorth DeckPlacement::operator()(const DeckPoint& point) const {
  const EastNorth placed =
      turned_ ? Rotated({point.x_m - middle_.x_m, point.y_m - middle_.y_m}, heading_deg_) : EastNorth{point.x_m, point.y_m};
  return {RoundToDigits(placed.east_m, 3), RoundToDigits(placed.north_m, 3)};
}

std::array<DeckPoint, 4> DeckRectangle::Corners() const {
  return {{{min_x, min_y}, {max_x, min_y}, {max_x, max_y}, {min_x, max_y}}};
}

// -------------------------------------------------------------------------------------------------- lounges

const std::array<RoomPoint, kLoungeQueuePlaces>& LoungeQueueM() {
  static const auto kQueue = [] {
    std::array<RoomPoint, kLoungeQueuePlaces> places;
    for (std::size_t k = 0; k < places.size(); ++k)
      places[k] = {6.2 + 0.75 * static_cast<double>(k / 4), 1.0 + 0.8 * static_cast<double>(k % 4)};
    return places;
  }();
  return kQueue;
}

const std::array<RoomSeat, kLoungeSeatPlaces>& LoungeSeatsM() {
  static const auto kSeats = [] {
    constexpr std::size_t kAlongTheBack = 10;
    std::array<RoomSeat, kLoungeSeatPlaces> seats;
    for (std::size_t k = 0; k < seats.size(); ++k)
      seats[k] = k < kAlongTheBack ? RoomSeat{{2.9 + 0.62 * static_cast<double>(k), 4.55}, true}
                                   : RoomSeat{{8.95, 1.2 + 0.62 * static_cast<double>(k - kAlongTheBack)}, false};
    return seats;
  }();
  return kSeats;
}

DeckPoint LoungeDesign::At(const RoomPoint& point) const {
  return {corner.x_m + along.x_m * point.along_m + back.x_m * point.depth_m,
          corner.y_m + along.y_m * point.along_m + back.y_m * point.depth_m};
}

std::array<DeckPoint, 4> LoungeDesign::Corners() const {
  const auto [length, depth] = kLoungeSizeM;
  return {At({0.0, 0.0}), At({length, 0.0}), At({length, depth}), At({0.0, depth})};
}

LoungeRoom LoungeRoom::Placed(const LoungeDesign& design, const DeckPlacement& place) {
  const auto at = [&](const RoomPoint& point) { return place(design.At(point)); };
  const auto each = [&](const auto& points) {
    std::array<EastNorth, std::tuple_size_v<std::remove_cvref_t<decltype(points)>>> placed;
    for (std::size_t i = 0; i < placed.size(); ++i) placed[i] = at(points[i]);
    return placed;
  };
  const double facing_stand = place.Bearing(Opposite(design.back));
  const double facing_back_along = place.Bearing(Opposite(design.along));

  LoungeRoom room;
  room.center = at({kLoungeSizeM.along_m / 2, kLoungeSizeM.depth_m / 2});
  room.bearing_deg = place.Bearing(design.along);
  const std::array<DeckPoint, 4> corners = design.Corners();
  for (std::size_t i = 0; i < corners.size(); ++i) room.corners[i] = place(corners[i]);
  room.door = at({kLoungeDoorAtM, 0.0});
  room.outside = at({kLoungeDoorAtM, -0.5});
  room.aisle = each(kLoungeAisleM);
  room.stair_top = at(kLoungeStairM[0]);
  room.stair_bottom = at(kLoungeStairM[1]);
  room.lift_inside = at(kLoungeLiftM[0]);
  room.lift_door = at(kLoungeLiftM[1]);
  room.lift_way = each(kLoungeLiftWayM);
  room.queue = each(LoungeQueueM());
  room.queue_bearing_deg = facing_stand;
  for (std::size_t i = 0; i < room.seats.size(); ++i) {
    const RoomSeat& seat = LoungeSeatsM()[i];
    room.seats[i] = {at(seat.at), seat.faces_front ? facing_stand : facing_back_along};
  }
  room.crew_spots = each(kLoungeCrewM);
  room.crew_way = each(kLoungeCrewWayM);
  room.crew_bearing_deg = facing_stand;
  return room;
}

LoungeRoom LoungeRoom::FromRecord(const Json& record) {
  using namespace deck_records;
  LoungeRoom room;
  Read(room.center, record.At("center_m"));
  room.bearing_deg = record.At("bearing_deg").AsReal();
  Read(room.corners, record.At("corners_m"));
  Read(room.door, record.At("door_m"));
  Read(room.outside, record.At("outside_m"));
  Read(room.aisle, record.At("aisle_m"));
  Read(room.stair_top, record.At("stair_m").At("top"));
  Read(room.stair_bottom, record.At("stair_m").At("bottom"));
  Read(room.lift_inside, record.At("lift_m").At("inside"));
  Read(room.lift_door, record.At("lift_m").At("door"));
  Read(room.lift_way, record.At("lift_way_m"));
  Read(room.queue, record.At("queue_m"));
  room.queue_bearing_deg = record.At("queue_bearing_deg").AsReal();
  const Json& seats = record.At("seats_m");
  for (std::size_t i = 0; i < room.seats.size(); ++i) {
    Read(room.seats[i].at, seats.At(i));
    room.seats[i].bearing_deg = seats.At(i).At(2).AsReal();
  }
  const Json& crew = record.At("crew_m");
  Read(room.crew_spots, crew.At("spots"));
  Read(room.crew_way, crew.At("way"));
  room.crew_bearing_deg = crew.At("bearing_deg").AsReal();
  return room;
}

Json LoungeRoom::ToRecord() const {
  using deck_records::Each;
  using deck_records::Of;
  Json::List places;
  places.reserve(seats.size());
  for (const Seat& seat : seats) places.push_back(Json::Array({seat.at.east_m, seat.at.north_m, seat.bearing_deg}));
  Json::Record record;
  record.Append("center_m", Of(center));
  record.Append("size_m", deck_records::Pair(kLoungeSizeM.along_m, kLoungeSizeM.depth_m));
  record.Append("height_m", kLoungeHeightM);
  record.Append("bearing_deg", bearing_deg);
  record.Append("corners_m", Each(corners));
  record.Append("door_m", Of(door));
  record.Append("door_width_m", kLoungeDoorWidthM);
  record.Append("outside_m", Of(outside));
  record.Append("aisle_m", Each(aisle));
  record.Append("stair_m", Json::Object({{"top", Of(stair_top)}, {"bottom", Of(stair_bottom)}, {"drop_m", kLoungeStairDropM}}));
  record.Append("lift_m", Json::Object({{"inside", Of(lift_inside)}, {"door", Of(lift_door)}}));
  record.Append("lift_way_m", Each(lift_way));
  record.Append("queue_m", Each(queue));
  record.Append("queue_bearing_deg", queue_bearing_deg);
  record.Append("seats_m", std::move(places));
  record.Append("crew_m",
                Json::Object({{"spots", Each(crew_spots)}, {"way", Each(crew_way)}, {"bearing_deg", crew_bearing_deg}}));
  return record;
}

// ------------------------------------------------------------------------------------- cabinets and shelters

std::vector<BoardingDesign> BoardingPointsFor(std::span<const StandService> stands, const DeckDimensions& dimensions) {
  std::vector<BoardingDesign> points;
  points.reserve(stands.size());
  for (const StandService& service : stands) {
    DeckPoint away{service.cabinet.x_m - service.stand.x_m, service.cabinet.y_m - service.stand.y_m};
    const double distance = Hypot(away.x_m, away.y_m);
    const double length = distance != 0 ? distance : 1.0;
    away = {away.x_m / length, away.y_m / length};
    const DeckPoint beside{-away.y_m, away.x_m};  // along the row is across the way the cabinet was put out
    const double step = dimensions.charger_radius_m + kBoardingGapM + kBoardingSizeM.x_m / 2;
    BoardingDesign point;
    point.id = "B" + std::to_string(points.size() + 1);
    point.gate = service.gate;
    point.charger = service.charger;
    point.at = {service.cabinet.x_m + beside.x_m * step, service.cabinet.y_m + beside.y_m * step};
    point.along_x = std::abs(beside.x_m) >= std::abs(beside.y_m);
    point.lounge = LoungeDesign{
        .corner = {point.at.x_m - beside.x_m * kLoungeCoreAtM.along_m - away.x_m * kLoungeCoreAtM.depth_m,
                   point.at.y_m - beside.y_m * kLoungeCoreAtM.along_m - away.y_m * kLoungeCoreAtM.depth_m},
        .along = beside,
        .back = away,
    };
    points.push_back(std::move(point));
  }
  return points;
}

// ------------------------------------------------------------------------------------------------- the rail

std::vector<std::vector<DeckPoint>> StraightRail(const DeckRectangle& deck) {
  const DeckRectangle rail{deck.min_x + kBarrierInsetM, deck.max_x - kBarrierInsetM, deck.min_y + kBarrierInsetM,
                           deck.max_y - kBarrierInsetM};
  const double corner = MinOf(0.22 * MinOf(deck.max_x - deck.min_x, deck.max_y - deck.min_y), 12.0) + kBarrierInsetM;
  const double west = rail.min_x + corner;
  const double east = rail.max_x - corner;
  const double south = rail.min_y + corner;
  const double north = rail.max_y - corner;
  return {{{west, rail.min_y}, {east, rail.min_y}},
          {{west, rail.max_y}, {east, rail.max_y}},
          {{rail.min_x, south}, {rail.min_x, north}},
          {{rail.max_x, south}, {rail.max_x, north}}};
}

std::vector<DeckPoint> RoundOutline(double radius_m) {
  std::vector<DeckPoint> ring;
  ring.reserve(kRoundDeckCorners + 1);
  for (int i = 0; i < kRoundDeckCorners; ++i) {
    const double angle = 2 * kPi * i / kRoundDeckCorners;
    ring.push_back({radius_m * std::cos(angle), radius_m * std::sin(angle)});
  }
  return ring;
}

std::vector<std::vector<DeckPoint>> RoundRail(double deck_radius_m) {
  std::vector<DeckPoint> ring = RoundOutline(deck_radius_m - kBarrierInsetM);
  ring.push_back(ring.front());
  return {std::move(ring)};
}

}  // namespace aerodt::models
