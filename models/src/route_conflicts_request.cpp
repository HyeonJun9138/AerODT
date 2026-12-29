// Reading what a request says about links and decks. Every refusal names the field and the reason.

#include <cstddef>
#include <initializer_list>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"
#include "aerodt/models/route_conflicts.hpp"

namespace aerodt::models {
namespace {

using foundation::geodesy::LonLat;
using foundation::geodesy::LonLatRing;
using foundation::records::Json;
using foundation::records::LooseReal;

[[noreturn]] void Refuse(const std::string& field, const std::string& reason) { throw std::invalid_argument(field + ": " + reason); }

[[nodiscard]] std::string Numbered(const char* list, std::size_t index) { return std::string(list) + "[" + std::to_string(index) + "]"; }

[[nodiscard]] bool OnTheGlobe(const LonLat& place) {
  return -90 <= place.latitude_deg && place.latitude_deg <= 90 && -180 <= place.longitude_deg && place.longitude_deg <= 180;
}

// Where a list of numbers belongs, whatever was sent is walked through: a text letter by letter, a record name by
// name. Nothing for what cannot be walked.
[[nodiscard]] std::optional<Json::List> Parts(const Json& value) {
  if (value.IsList()) return value.AsList();
  Json::List parts;
  if (value.IsRecord()) {
    for (const auto& [name, held] : value.AsRecord().Members()) parts.emplace_back(name);
    return parts;
  }
  if (!value.IsText()) return std::nullopt;
  const std::string& text = value.AsText();
  for (std::size_t at = 0; at < text.size();) {
    const std::size_t from = at;
    static_cast<void>(foundation::text::NextCharacter(text, at));
    parts.emplace_back(text.substr(from, at - from));
  }
  return parts;
}

[[nodiscard]] Json ReadEnd(const Json& raw, const std::string& field) {
  const auto longitude = LooseReal(raw.Get("longitude"));
  const auto latitude = LooseReal(raw.Get("latitude"));
  const auto height = LooseReal(raw.Get("height"));
  const auto ground = LooseReal(raw.Get("ground", 0.0));
  if (!longitude || !latitude || !height || !ground) Refuse(field, "longitude, latitude and height expected");
  if (!OnTheGlobe({*longitude, *latitude})) Refuse(field, "outside the globe");
  return Json::Object({{"longitude", *longitude}, {"latitude", *latitude}, {"height", *height}, {"ground", *ground}});
}

[[nodiscard]] Json ReadGrounds(const Json& raw, const std::string& field) {
  const auto parts = Parts(raw);
  if (!parts) Refuse(field, "numbers expected");
  Json::List grounds;
  for (const Json& part : *parts) {
    const auto ground = LooseReal(part);
    if (!ground) Refuse(field, "numbers expected");
    grounds.emplace_back(*ground);
  }
  return grounds;
}

[[nodiscard]] LonLat ReadCorner(const Json& raw, const std::string& field) {
  std::optional<double> longitude, latitude;
  if (raw.IsRecord()) {
    longitude = LooseReal(raw.Get("longitude"));
    latitude = LooseReal(raw.Get("latitude"));
  } else if (const auto parts = Parts(raw); parts && parts->size() >= 2) {
    longitude = LooseReal((*parts)[0]);
    latitude = LooseReal((*parts)[1]);
  }
  if (!longitude || !latitude) Refuse(field, "longitude and latitude expected");
  const LonLat corner{*longitude, *latitude};
  if (!OnTheGlobe(corner)) Refuse(field, "outside the globe");
  return corner;
}

// What would keep the server busy for ever is refused before any cell is listed.
void RefuseTooMuchGround(const std::vector<Json>& links) {
  double cells = 0.0;
  for (std::size_t index = 0; index < links.size(); ++index) {
    const std::string field = Numbered("links", index);
    const ConflictLink link = ConflictLink::FromRecord(links[index]);
    if (link.half_width_m > kMaxLinkWidthM / 2) Refuse(field + ".width_m", "폭은 5,000 m까지 입력할 수 있습니다.");
    cells += CountCellsForLink(link);
    if (!(cells <= kMaxCellsPerRequest)) Refuse(field, "구간이 지나는 지역이 너무 넓어 건물을 확인할 수 없습니다.");
  }
}

}  // namespace

std::vector<Json> ReadLinks(const Json& links) {
  if (!links.IsList()) Refuse("links", "list expected");
  const Json::List& sent = links.AsList();
  if (sent.empty()) Refuse("links", "at least one link");
  if (sent.size() > kMaxLinksPerRequest) Refuse("links", "at most " + std::to_string(kMaxLinksPerRequest) + " per request");
  std::vector<Json> read;
  for (std::size_t index = 0; index < sent.size(); ++index) {
    const Json& raw = sent[index];
    const std::string field = Numbered("links", index);
    if (!raw.IsRecord() || !raw.Get("id").Truthy()) Refuse(field + ".id", "required");
    Json link = Json::Object({{"id", raw.At("id")}, {"width_m", raw.Get("width_m")}, {"segment", raw.Get("segment")}});
    for (const char* end : {"from", "to"}) link.Set(end, ReadEnd(raw.Get(end), field + "." + end));
    if (const Json* available = raw.Find("terrain_available")) {
      link.Set("terrain_available", available->IsBool() && available->AsBool());
    }
    if (const Json grounds = raw.Get("grounds"); !grounds.IsNull()) link.Set("grounds", ReadGrounds(grounds, field + ".grounds"));
    if (const Json pad = raw.Get("pad"); !pad.IsNull()) {
      if (pad != Json("from") && pad != Json("to")) Refuse(field + ".pad", "one of from, to");
      link.Set("pad", pad);
    }
    read.push_back(std::move(link));
  }
  RefuseTooMuchGround(read);
  return read;
}

std::vector<LonLatRing> ReadCleared(const Json& cleared) {
  if (cleared.IsNull()) return {};
  if (!cleared.IsList()) Refuse("cleared", "list of outlines expected");
  const Json::List& sent = cleared.AsList();
  if (sent.size() > kMaxClearedOutlines) Refuse("cleared", "at most " + std::to_string(kMaxClearedOutlines) + " outlines");
  std::vector<LonLatRing> outlines;
  for (std::size_t index = 0; index < sent.size(); ++index) {
    const std::string field = Numbered("cleared", index);
    if (!sent[index].IsList()) Refuse(field, "list of points expected");
    const Json::List& corners = sent[index].AsList();
    if (corners.size() > kMaxClearedPoints) Refuse(field, "at most " + std::to_string(kMaxClearedPoints) + " points");
    LonLatRing outline;
    outline.reserve(corners.size());
    for (const Json& corner : corners) outline.push_back(ReadCorner(corner, field));
    // An outline of two points encloses nothing; it is dropped rather than refused.
    if (outline.size() >= 3) outlines.push_back(std::move(outline));
  }
  return outlines;
}

}  // namespace aerodt::models
