#pragma once

// Versioned vertiport resource reports shared with a PSU.
//
// The report is an observation, not a second world state. A vertiport operator builds it from the authoritative runtime
// observation plus its own operational availability decisions. A PSU may sequence traffic from the report, but may not infer
// that an unreported or stale resource is free.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::contracts {

inline constexpr std::int64_t kVertiportReportSchemaVersion = 1;

// In the order of their names, which is the order an operator reports them in.
enum class ResourceType { kCharger, kFato, kStand };
enum class OperationalState { kAvailable, kClosed, kMaintenance, kUnknown };

inline constexpr ResourceType kResourceTypes[] = {ResourceType::kCharger, ResourceType::kFato, ResourceType::kStand};
inline constexpr OperationalState kOperationalStates[] = {OperationalState::kAvailable, OperationalState::kClosed,
                                                          OperationalState::kMaintenance, OperationalState::kUnknown};

[[nodiscard]] std::string_view NameOf(ResourceType type);       // "stand"
[[nodiscard]] std::string_view NameOf(OperationalState state);  // "maintenance"
// Throw std::invalid_argument for a name no report may use.
[[nodiscard]] ResourceType ResourceTypeOf(std::string_view name);
[[nodiscard]] OperationalState OperationalStateOf(std::string_view name);

// One resource as reported by the operator that owns the facility.
struct VertiportResourceState {
  std::string resource_id;
  ResourceType resource_type{ResourceType::kStand};
  OperationalState operational_state{OperationalState::kAvailable};
  std::optional<std::string> occupant_id;     // a flight on a FATO, an aircraft on a stand
  std::optional<std::string> reservation_id;  // a flight
  std::int64_t revision{};

  [[nodiscard]] bool Usable() const { return operational_state == OperationalState::kAvailable; }
  // Throws std::invalid_argument when the state could not have come from an operator.
  void Validate() const;
  [[nodiscard]] foundation::records::Json ToRecord() const;

  friend bool operator==(const VertiportResourceState&, const VertiportResourceState&) = default;
};

// ICD payload emitted by exactly one vertiport operator. Nobody changes a report that has been sent.
struct VertiportResourceReport {
  // A resource and who stands on it, or who has reserved it.
  using Holder = std::pair<std::string_view, std::string_view>;

  std::string vertiport_id;
  std::int64_t sequence{};
  double observed_s{};
  double valid_until_s{};
  std::vector<VertiportResourceState> resources;
  std::string operator_id;
  std::int64_t schema_version{kVertiportReportSchemaVersion};

  // Throws std::invalid_argument when a PSU must not take the report. The states in it have been validated on their own.
  void Validate() const;
  // Null when the operator does not report such a resource.
  [[nodiscard]] const VertiportResourceState* Resource(ResourceType type, std::string_view resource_id) const;
  // Whether `owner` may use the resource: it works, and nobody else stands on it or has reserved it.
  [[nodiscard]] bool UsableBy(ResourceType type, std::string_view resource_id, std::optional<std::string_view> owner) const;
  [[nodiscard]] std::size_t UsableCount(ResourceType type) const;
  // The resources of one type that are held, in the order of the report. The texts belong to the report.
  [[nodiscard]] std::vector<Holder> Occupants(ResourceType type) const;
  [[nodiscard]] std::vector<Holder> Reservations(ResourceType type) const;
  [[nodiscard]] foundation::records::Json ToRecord() const;

  friend bool operator==(const VertiportResourceReport&, const VertiportResourceReport&) = default;
};

}  // namespace aerodt::engine::contracts
