#pragma once

// JSON text of the live stream (version 1): what the twin holds at one moment, as the browser reads it.
//
// The text is byte for byte what Python's json module makes of the dataclasses: the members in the order of the record,
// the shortest text of every number, whole numbers without a point, no spaces, letters outside ASCII as they are. The
// browser compares nested objects as text, so the order must not change from one frame to the next.
//
// A compact entity (`compact_kinds`, ADR 20261120_satellite_view_detail) carries the fields the browser transport packs -
// the twelve descriptive ones and the numeric ones (communication/browser/snapshot_codec.js FIELDS, STATIC_NAMES) - and
// leaves out the rest, which for a satellite are UAM-only and always empty (battery, rotor, charging, ground action ...).
// Numbers are rounded to what a map can show: 0.1 m in ECEF, millimetre per second, 1e-7 degree, millisecond. A satellite
// goes from about 1.05 KB to about 0.73 KB, and every entity of a compact stream takes the browser decoder's fast path
// (all twelve descriptive and all numeric fields present, nothing else).

#include <array>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::communication::web {

// The descriptive fields the browser keeps per entity (snapshot_codec.js STATIC_NAMES).
inline constexpr std::array<std::string_view, 12> kCompactText{
    "entity_id", "name",            "kind",       "derivation",         "quality",      "source",
    "model_id",  "visual_asset_id", "provenance", "orientation_source", "visual_match", "flight_phase"};

struct CompactNumber {
  static constexpr int kAsItIs = -1;
  std::string_view name;
  int decimals;
};
// The numeric fields the browser packs (snapshot_codec.js FIELDS), with their rounding.
inline constexpr std::array<CompactNumber, 17> kCompactNumbers{{{"position_ecef_m", 1},
                                                                {"velocity_ecef_mps", 3},
                                                                {"latitude_deg", 7},
                                                                {"longitude_deg", 7},
                                                                {"altitude_m", 1},
                                                                {"heading_deg", 2},
                                                                {"state_time", 3},
                                                                {"observation_time", 3},
                                                                {"received_time", 3},
                                                                {"orbit_epoch", 3},
                                                                {"valid_until", 3},
                                                                {"discontinuity", CompactNumber::kAsItIs},
                                                                {"continuity_id", CompactNumber::kAsItIs},
                                                                {"pitch_deg", 2},
                                                                {"roll_deg", 2},
                                                                {"tilt_deg", 2},
                                                                {"rotor_radps", 2}}};

// What a message says besides the snapshot.
struct StreamOptions {
  engine::contracts::Capabilities capabilities;
  // How many seconds of the twin pass in one second. Left out when there is none.
  std::optional<foundation::records::Number> clock_rate;
  // The kinds of entity that are sent in the compact form.
  std::vector<std::string> compact_kinds;
  // How much of a kind a reduced stream left out. Null: the message has no `detail`.
  foundation::records::Json detail;
};

// The `entities` array alone. A heartbeat writes it once and uses it for every stream that shows the same entities.
[[nodiscard]] std::string EncodeEntities(std::span<const engine::contracts::TwinEntity> entities,
                                         std::span<const std::string> compact_kinds = {});
[[nodiscard]] std::string EncodeSnapshot(const engine::contracts::Snapshot& snapshot, const StreamOptions& options = {});
// The same message around an array that is written already; `snapshot.entities` and `compact_kinds` are not looked at.
[[nodiscard]] std::string EncodeSnapshot(const engine::contracts::Snapshot& snapshot, std::string_view entities,
                                         const StreamOptions& options);

// One number of the stream. A value that is not finite has no JSON text: std::invalid_argument.
void AppendReal(std::string& text, double value);
// The same after `round(value, decimals)`; at least one decimal.
void AppendRounded(std::string& text, double value, int decimals);

}  // namespace aerodt::communication::web
