#include "aerodt/solutions/aam/mission/manual_surfaces.hpp"

#include <cmath>
#include <stdexcept>
#include <string_view>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {

using foundation::numeric::CompensatedSum;
using foundation::records::Json;

namespace {

[[nodiscard]] const Json& ItemAt(const Json& list, std::size_t index) {
  if (index >= list.AsList().size()) throw std::out_of_range("list index out of range");
  return list.AsList()[index];
}

[[nodiscard]] bool IsFiniteNumber(const Json* value) { return value && value->IsNumber() && std::isfinite(value->AsReal()); }

[[nodiscard]] ContactDeck ReadContactDeck(const Json& item, const Geodetic& origin) {
  if (!item.IsRecord()) throw std::invalid_argument("deck object required");
  const Json* const height = item.Find("height_m");
  const Json* const ring = item.Find("outline");
  if (!IsFiniteNumber(height) || height->AsReal() < -500 || height->AsReal() > 10000) {
    throw std::invalid_argument("deck height");
  }
  if (!ring || !ring->IsList() || ring->Size() < 3 || ring->Size() > 256) throw std::invalid_argument("deck outline");
  ContactDeck deck;
  deck.down_m = origin.altitude_m - height->AsReal();
  deck.outline_m.reserve(ring->Size());
  for (const Json& point : ring->AsList()) {
    if (!point.IsList() || point.Size() != 2 || !IsFiniteNumber(&ItemAt(point, 0)) || !IsFiniteNumber(&ItemAt(point, 1))) {
      throw std::invalid_argument("deck point");
    }
    const LocalPosition corner = LocalPositionOf({ItemAt(point, 1).AsReal(), ItemAt(point, 0).AsReal(), 0.0}, origin);
    if (std::abs(corner.east_m) > 1e6 || std::abs(corner.north_m) > 1e6) throw std::invalid_argument("deck distance");
    deck.outline_m.push_back({corner.north_m, corner.east_m});
  }
  CompensatedSum doubled_area;
  for (std::size_t i = 0; i < deck.outline_m.size(); ++i) {
    const auto& a = deck.outline_m[i];
    const auto& b = deck.outline_m[(i + 1) % deck.outline_m.size()];
    doubled_area.Add(a[0] * b[1] - b[0] * a[1]);
  }
  const double area_m2 = std::abs(doubled_area.Value()) / 2;
  if (!(1 <= area_m2 && area_m2 <= 1e7)) throw std::invalid_argument("deck area");
  return deck;
}

// Whether the start point, (0, 0), is inside: a line from it to the east crosses the outline an odd number of times.
[[nodiscard]] bool SurroundsStart(const std::vector<std::array<double, 2>>& outline_m) {
  bool inside = false;
  for (std::size_t i = 0; i < outline_m.size(); ++i) {
    const auto [x, y] = outline_m[i];
    const auto [a, b] = outline_m[(i + 1) % outline_m.size()];
    if ((y > 0) != (b > 0) && 0 < (a - x) * (-y) / (b - y) + x) inside = !inside;
  }
  return inside;
}

// The deck the flight leaves from: the one its first point is measured from, else the vertiport that was asked for. Null
// when there is neither.
[[nodiscard]] Json DepartureDeck(const Json& plan, const Json& point) {
  constexpr std::string_view kDeck = "deck:";
  if (point.Size() > 3 && ItemAt(point, 3).IsText()) {
    const std::string_view datum = ItemAt(point, 3).AsText();
    if (datum.starts_with(kDeck) && datum.size() > kDeck.size()) return Json(datum.substr(kDeck.size()));
  }
  const Json* const request = plan.Find("request");
  return request ? request->Get("from_vertiport") : Json();
}

}  // namespace

std::vector<ContactDeck> ReadContactDecks(const Json& value, const Geodetic& origin) {
  if (!value.IsList() || value.Size() > 128) throw std::invalid_argument("contact_decks: at most 128 decks");
  std::vector<ContactDeck> decks;
  decks.reserve(value.Size());
  for (const Json& item : value.AsList()) decks.push_back(ReadContactDeck(item, origin));
  return decks;
}

DepartureSurface FindDepartureSurface(const Json& plan, double altitude_m, const Json& decks) {
  const Json& point = ItemAt(ItemAt(plan.At("legs"), 0).At("path"), 0);
  DepartureSurface surface;
  surface.origin = {ItemAt(point, 1).AsReal(), ItemAt(point, 0).AsReal(), altitude_m};
  surface.decks = ReadContactDecks(decks, surface.origin);
  const Json identifier = DepartureDeck(plan, point);
  if (!identifier.Truthy()) return surface;

  std::size_t matches = 0;
  for (std::size_t i = 0; i < decks.Size(); ++i) {
    if (ItemAt(decks, i).Get("id") != identifier) continue;
    ++matches;
    surface.deck = i;
  }
  if (matches != 1) throw std::invalid_argument("출발 데크가 아직 준비되지 않았습니다. 지도 로딩 후 다시 시작하세요");
  if (!SurroundsStart(surface.decks[*surface.deck].outline_m)) {
    throw std::invalid_argument("출발 GATE가 데크 내부에 없습니다. 버티포트 배치를 확인하세요");
  }
  surface.origin.altitude_m = ItemAt(decks, *surface.deck).At("height_m").AsReal();
  surface.decks = ReadContactDecks(decks, surface.origin);
  return surface;
}

}  // namespace aerodt::solutions::aam::mission
