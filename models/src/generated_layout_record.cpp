// A deck as the record that is stored, hashed by the design reports and drawn by the browser.

#include <algorithm>
#include <array>
#include <cstddef>
#include <iterator>
#include <string_view>
#include <utility>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/generated_layout.hpp"
#include "deck_records.hpp"

namespace aerodt::models {

using deck_records::Each;
using deck_records::ItemsOf;
using deck_records::Of;
using deck_records::Read;
using deck_records::ValueAt;
using foundation::records::Json;
using foundation::records::MissingField;
using foundation::records::OrNull;

namespace {

constexpr int kSchemaVersion = 3;
constexpr std::string_view kStudioPattern = "studio";
constexpr const char* kStoreyNote = "Derived terminal storey beneath the deck; representative, not a surveyed design.";

constexpr std::array<const char*, 3> kNodeKinds{"gate", "fato", "junction"};  // by DeckNodeKind

template <typename Item, typename Write>
[[nodiscard]] Json Records(const std::vector<Item>& items, Write&& write) {
  Json::List records;
  records.reserve(items.size());
  for (const Item& item : items) {
    Json::Record record;
    write(record, item);
    records.emplace_back(std::move(record));
  }
  return records;
}

[[nodiscard]] Json RecordOf(const DeckFrame& frame) {
  return Json::Object({{"latitude", frame.latitude_deg},
                       {"longitude", frame.longitude_deg},
                       {"altitude_m", OrNull(frame.altitude_m)},
                       {"heading_deg", frame.heading_deg}});
}

[[nodiscard]] Json RecordOf(const DeckPlatform& platform) {
  Json::Record record;
  record.Append("corners_m", Each(platform.corners));
  record.Append("height_m", platform.height_m);
  record.Append("size_m", Of(platform.size));
  if (platform.round) record.Append("corner_radius_m", platform.round->radius_m);
  if (!platform.outline.empty()) record.Append("outline_m", Each(platform.outline));
  if (platform.round) {
    record.Append("outline_center_m", Of(platform.round->center));
    record.Append("outline_radius_m", platform.round->radius_m);
  }
  return record;
}

[[nodiscard]] Json RecordOf(const DeckNameArea& area) {
  return Json::Object({{"center_m", Of(area.center)},
                       {"along", "x"},
                       {"length_m", area.length_m},
                       {"height_m", area.height_m},
                       {"strip_m", area.strip_m}});
}

[[nodiscard]] Json RecordOf(const DeckRail& rail) {
  Json::List runs;
  for (const std::vector<EastNorth>& run : rail.runs) runs.push_back(Each(run));
  return Json::Object({{"height_m", rail.height_m},
                       {"inset_m", rail.inset_m},
                       {"post_pitch_m", rail.post_pitch_m},
                       {"runs_m", std::move(runs)}});
}

[[nodiscard]] Json FatosOf(const GeneratedLayout& layout) {
  return Records(layout.fatos, [](Json::Record& record, const DeckFato& fato) {
    record.Append("id", fato.id);
    record.Append("role", NameOf(fato.role));
    record.Append("marking", "F");
    record.Append("center_m", Of(fato.center));
    record.Append("side", fato.side);
    record.Append("radius_m", fato.radius_m);
    record.Append("tlof_radius_m", fato.tlof_radius_m);
    record.Append("safety_radius_m", fato.safety_radius_m);
  });
}

[[nodiscard]] Json GatesOf(const GeneratedLayout& layout) {
  return Records(layout.gates, [](Json::Record& record, const DeckGate& gate) {
    record.Append("id", gate.id);
    record.Append("marking", gate.id);
    record.Append("center_m", Of(gate.center));
    record.Append("radius_m", gate.radius_m);
  });
}

[[nodiscard]] Json ChargersOf(const GeneratedLayout& layout) {
  return Records(layout.chargers, [](Json::Record& record, const DeckCharger& charger) {
    record.Append("id", charger.id);
    record.Append("gate", charger.gate);
    record.Append("center_m", Of(charger.center));
    record.Append("radius_m", charger.radius_m);
  });
}

[[nodiscard]] Json NodesOf(const GeneratedLayout& layout) {
  return Records(layout.nodes, [](Json::Record& record, const DeckNode& node) {
    record.Append("id", node.id);
    record.Append("kind", kNodeKinds[static_cast<std::size_t>(node.kind)]);
    record.Append("position_m", Of(node.position));
    if (node.role) record.Append("role", NameOf(*node.role));
  });
}

[[nodiscard]] Json EdgesOf(const GeneratedLayout& layout) {
  return Records(layout.edges, [](Json::Record& record, const DeckEdge& edge) {
    record.Append("id", edge.id);
    record.Append("from", edge.from);
    record.Append("to", edge.to);
    record.Append("kind", edge.kind);
    record.Append("length_m", edge.length_m);
    record.Append("width_m", edge.width_m);
    record.Append("points_m", Each(edge.points));
    if (edge.direction) record.Append("direction", *edge.direction);
  });
}

[[nodiscard]] Json BoardingPointsOf(const GeneratedLayout& layout) {
  return Records(layout.boarding_points, [](Json::Record& record, const DeckBoardingPoint& point) {
    record.Append("id", point.id);
    record.Append("gate", point.gate);
    record.Append("charger", OrNull(point.charger));
    record.Append("center_m", Of(point.center));
    record.Append("size_m", Of(point.size));
    record.Append("height_m", point.height_m);
    record.Append("along", point.along_x ? "x" : "y");
    if (point.lounge) record.Append("lounge", point.lounge->ToRecord());
  });
}

[[nodiscard]] Json RecordOf(const DeckBounds& bounds) {
  return Json::Object({{"min", Of(bounds.min)}, {"max", Of(bounds.max)}});
}

// ---------------------------------------------------------------------------------------------------- reading

[[nodiscard]] std::string TextOf(const Json& record, std::string_view name) {
  return record.TextIf(name).value_or(std::string());
}
[[nodiscard]] double RealOf(const Json& record, std::string_view name) { return record.RealIf(name).value_or(0.0); }

[[nodiscard]] EastNorth PointOf(const Json& record, std::string_view name) {
  EastNorth point;
  if (const Json* const stored = record.Find(name)) Read(point, *stored);
  return point;
}

// The part `name` when there is something in it.
[[nodiscard]] const Json* PartOf(const Json& record, std::string_view name) {
  const Json* const part = record.Find(name);
  return part && part->Truthy() ? part : nullptr;
}

[[nodiscard]] DeckFrame FrameFrom(const Json& stored) {
  DeckFrame frame;
  frame.latitude_deg = stored.Get("latitude", 0.0).AsNumber();
  frame.longitude_deg = stored.Get("longitude", 0.0).AsNumber();
  if (const Json* const altitude = stored.Find("altitude_m"); altitude && !altitude->IsNull())
    frame.altitude_m = altitude->AsNumber();
  frame.heading_deg = RealOf(stored, "heading_deg");
  return frame;
}

[[nodiscard]] DeckPlatform PlatformFrom(const Json& stored) {
  DeckPlatform platform;
  if (const Json* const corners = PartOf(stored, "corners_m")) Read(platform.corners, *corners);
  platform.height_m = RealOf(stored, "height_m");
  platform.size = PointOf(stored, "size_m");
  if (const Json* const outline = PartOf(stored, "outline_m")) Read(platform.outline, *outline);
  if (const auto radius_m = stored.RealIf("outline_radius_m"))
    platform.round = DeckPlatform::Round{PointOf(stored, "outline_center_m"), *radius_m};
  return platform;
}

[[nodiscard]] DeckFato FatoFrom(const Json& stored) {
  return {stored.At("id").AsText(),         PadRoleNamed(TextOf(stored, "role")).value_or(PadRole::kNone),
          PointOf(stored, "center_m"),      TextOf(stored, "side"),
          RealOf(stored, "radius_m"),       RealOf(stored, "tlof_radius_m"),
          RealOf(stored, "safety_radius_m")};
}

[[nodiscard]] DeckNode NodeFrom(const Json& stored) {
  DeckNode node{stored.At("id").AsText(), DeckNodeKind::kJunction, PointOf(stored, "position_m"),
                PadRoleNamed(TextOf(stored, "role"))};
  const std::string kind = TextOf(stored, "kind");
  const auto known = std::find(kNodeKinds.begin(), kNodeKinds.end(), kind);
  if (known != kNodeKinds.end()) node.kind = static_cast<DeckNodeKind>(known - kNodeKinds.begin());
  return node;
}

[[nodiscard]] std::vector<DeckEdge> EdgesFrom(const Json& record) {
  std::vector<DeckEdge> edges;
  const Json* const list = PartOf(record, "edges");
  if (!list) return edges;
  for (const Json& stored : list->AsList()) {
    const Json* const from = stored.Find("from");
    const Json* const to = stored.Find("to");
    if (!from || !from->IsText() || !to || !to->IsText()) continue;  // joins nothing
    DeckEdge edge{TextOf(stored, "id"),
                  from->AsText(),
                  to->AsText(),
                  TextOf(stored, "kind"),
                  RealOf(stored, "length_m"),
                  RealOf(stored, "width_m"),
                  {},
                  stored.TextIf("direction")};
    if (const Json* const points = PartOf(stored, "points_m")) Read(edge.points, *points);
    edges.push_back(std::move(edge));
  }
  return edges;
}

[[nodiscard]] DeckRail RailFrom(const Json& stored) {
  DeckRail rail{RealOf(stored, "height_m"), RealOf(stored, "inset_m"), RealOf(stored, "post_pitch_m"), {}};
  rail.runs = ItemsOf<std::vector<EastNorth>>(stored, "runs_m", [](const Json& run) {
    std::vector<EastNorth> points;
    Read(points, run);
    return points;
  });
  return rail;
}

}  // namespace

// ------------------------------------------------------------------------------------------------ the storey

TerminalStorey TerminalStorey::FromRecord(const Json& record) {
  TerminalStorey storey;
  Read(storey.outline_m, record.At("outline_m"));
  storey.cores = ItemsOf<StoreyCore>(record, "cores", [](const Json& stored) {
    StoreyCore core;
    core.id = stored.At("id").AsText();
    core.boarding = TextOf(stored, "boarding");
    core.gate = TextOf(stored, "gate");
    core.charger = stored.TextIf("charger");
    core.center_m = ValueAt<FloorPoint>(stored, "center_m");
    core.size_m = ValueAt<FloorPoint>(stored, "size_m");
    core.deck_height_m = RealOf(stored, "deck_height_m");
    if (PartOf(stored, "landing_m")) core.landing_m = ValueAt<FloorPoint>(stored, "landing_m");
    if (PartOf(stored, "deck_exit_m")) core.deck_exit_m = ValueAt<FloorPoint>(stored, "deck_exit_m");
    return core;
  });
  storey.ground_clearance_m = RealOf(record, "ground_clearance_m");
  if (const Json* const plan = PartOf(record, "plan")) storey.plan = TerminalPlan::FromRecord(*plan);
  return storey;
}

Json TerminalStorey::ToRecord() const {
  Json::Record record;
  record.Append("floor_drop_m", kTerminalStoreyM);
  record.Append("storey_m", kTerminalStoreyM);
  record.Append("clear_height_m", kTerminalClearM);
  record.Append("ground_clearance_m", ground_clearance_m);
  record.Append("inset_m", kTerminalInsetM);
  record.Append("outline_m", Each(outline_m));
  record.Append("cores", Records(cores, [](Json::Record& stored, const StoreyCore& core) {
                  stored.Append("id", core.id);
                  stored.Append("boarding", core.boarding);
                  stored.Append("gate", core.gate);
                  stored.Append("charger", OrNull(core.charger));
                  stored.Append("center_m", Of(core.center_m));
                  stored.Append("size_m", Of(core.size_m));
                  stored.Append("deck_height_m", core.deck_height_m);
                  stored.Append("landing_m", Of(core.landing_m));
                  if (core.deck_exit_m) stored.Append("deck_exit_m", Of(*core.deck_exit_m));
                }));
  if (plan) record.Append("plan", plan->ToRecord());
  record.Append("note", kStoreyNote);
  return record;
}

// ---------------------------------------------------------------------------------------------------- the deck

DeckBoardingPoint DeckBoardingPoint::FromRecord(const Json& stored) {
  DeckBoardingPoint point{
      TextOf(stored, "id"),      TextOf(stored, "gate"),     stored.TextIf("charger"),       PointOf(stored, "center_m"),
      PointOf(stored, "size_m"), RealOf(stored, "height_m"), TextOf(stored, "along") == "x", std::nullopt};
  if (const Json* const lounge = PartOf(stored, "lounge")) {
    try {
      point.lounge = LoungeRoom::FromRecord(*lounge);
    } catch (const MissingField&) {  // a room of an earlier day, before there was a lift in it
    }
  }
  return point;
}

Json DeckLighting(const std::optional<EastNorth>& beacon) {
  Json::Record lamp{{"colour", "white"}, {"period_s", 2.0}, {"flash_s", 0.35}};
  if (beacon) lamp.Append("center_m", Of(*beacon));
  return Json::Object({
      {"fato_perimeter", Json::Object({{"colour", "green"}, {"spacing_m", 5.0}, {"minimum", 8}})},
      {"taxiway_centreline", Json::Object({{"colour", "green"}, {"spacing_m", 12.0}})},
      {"taxiway_edge", Json::Object({{"colour", "blue"}, {"spacing_m", 18.0}})},
      {"beacon", std::move(lamp)},
      {"note",
       "대표 제원입니다. FATO 주변등은 녹색, 유도로 중심선은 녹색, 유도로 가장자리는 청색, "
       "식별 비콘은 백색 섬광 — 실제 인증 조명 설계가 아닙니다."},
  });
}

GeneratedLayout GeneratedLayout::FromRecord(const Json& record) {
  GeneratedLayout layout;
  layout.pattern = TextOf(record, "pattern");
  layout.pattern_label = TextOf(record, "pattern_label");
  if (const Json* const part = PartOf(record, "frame")) layout.frame = FrameFrom(*part);
  if (const Json* const part = PartOf(record, "dimensions")) layout.dimensions = DeckDimensions::FromRecord(*part);
  layout.takeoff_height_m = record.RealIf("takeoff_height_m");
  layout.landing_height_m = record.RealIf("landing_height_m");
  if (const auto reference = record.TextIf("ground_reference"))
    for (const GroundReference known :
         {GroundReference::kHighest, GroundReference::kMean, GroundReference::kLowest, GroundReference::kManual})
      if (*reference == NameOf(known)) layout.ground_reference = known;
  if (const Json* const part = PartOf(record, "platform")) layout.platform = PlatformFrom(*part);
  if (const Json* const part = PartOf(record, "name_area"))
    layout.name_area = DeckNameArea{PointOf(*part, "center_m"), RealOf(*part, "length_m"), RealOf(*part, "height_m"),
                                    RealOf(*part, "strip_m")};
  layout.fatos = ItemsOf<DeckFato>(record, "fatos", &FatoFrom);
  layout.gates = ItemsOf<DeckGate>(record, "gates", [](const Json& stored) {
    return DeckGate{stored.At("id").AsText(), PointOf(stored, "center_m"), RealOf(stored, "radius_m")};
  });
  layout.chargers = ItemsOf<DeckCharger>(record, "chargers", [](const Json& stored) {
    return DeckCharger{TextOf(stored, "id"), TextOf(stored, "gate"), PointOf(stored, "center_m"), RealOf(stored, "radius_m")};
  });
  layout.nodes = ItemsOf<DeckNode>(record, "nodes", &NodeFrom);
  layout.edges = EdgesFrom(record);
  if (const Json* const part = PartOf(record, "barrier")) layout.barrier = RailFrom(*part);
  if (const Json* const lighting = PartOf(record, "lighting"))
    if (const Json* const beacon = lighting->Find("beacon"); beacon && beacon->Contains("center_m"))
      layout.beacon = PointOf(*beacon, "center_m");
  layout.boarding_points = ItemsOf<DeckBoardingPoint>(record, "boarding_points", &DeckBoardingPoint::FromRecord);
  if (const Json* const part = PartOf(record, "terminal")) layout.terminal = TerminalStorey::FromRecord(*part);
  if (const Json* const part = PartOf(record, "bounds_m"))
    layout.bounds = DeckBounds{PointOf(*part, "min"), PointOf(*part, "max")};
  layout.note = TextOf(record, "note");
  if (const auto carriers = record.IntegerIf("carrier_count")) layout.carrier_count = static_cast<int>(*carriers);
  return layout;
}

Json GeneratedLayout::ToRecord() const {
  const bool drawn = pattern == kStudioPattern;
  Json::Record record;
  record.Append("schema_version", kSchemaVersion);
  record.Append("pattern", pattern);
  if (drawn && carrier_count) record.Append("carrier_count", *carrier_count);
  record.Append("pattern_label", pattern_label);
  if (frame) record.Append("frame", RecordOf(*frame));
  if (dimensions) record.Append("dimensions", dimensions->ToRecord());
  if (takeoff_height_m) record.Append("takeoff_height_m", *takeoff_height_m);
  if (landing_height_m) record.Append("landing_height_m", *landing_height_m);
  if (ground_reference) record.Append("ground_reference", NameOf(*ground_reference));
  if (platform) record.Append("platform", RecordOf(*platform));
  if (name_area) record.Append("name_area", RecordOf(*name_area));
  record.Append("fatos", FatosOf(*this));
  record.Append("gates", GatesOf(*this));
  record.Append("chargers", ChargersOf(*this));
  record.Append("nodes", NodesOf(*this));
  record.Append("edges", EdgesOf(*this));
  if (barrier) record.Append("barrier", RecordOf(*barrier));
  if (beacon) record.Append("lighting", DeckLighting(beacon));
  record.Append("boarding_points", BoardingPointsOf(*this));
  if (terminal && !drawn) record.Append("terminal", terminal->ToRecord());
  if (bounds) record.Append("bounds_m", RecordOf(*bounds));
  record.Append("note", note);
  if (terminal && drawn) record.Append("terminal", terminal->ToRecord());
  if (carrier_count && !drawn) record.Append("carrier_count", *carrier_count);
  return record;
}

VertiportLayout GeneratedLayout::ForFlights() const { return VertiportLayout::FromRecord(ToRecord()); }

}  // namespace aerodt::models
