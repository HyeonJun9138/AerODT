#include "aerodt/engine/contracts/vertiport_resources.hpp"

#include <cmath>
#include <set>
#include <stdexcept>

namespace aerodt::engine::contracts {
namespace {

using foundation::records::Json;
using foundation::records::OrNull;

void RequireFinite(double value, const char* name) {
  if (!std::isfinite(value)) throw std::invalid_argument(std::string(name) + " must be finite");
}

[[nodiscard]] std::vector<VertiportResourceReport::Holder> HoldersOf(
    const VertiportResourceReport& report, ResourceType type, std::optional<std::string> VertiportResourceState::* holder) {
  std::vector<VertiportResourceReport::Holder> held;
  for (const VertiportResourceState& resource : report.resources) {
    if (resource.resource_type == type && resource.*holder) held.emplace_back(resource.resource_id, *(resource.*holder));
  }
  return held;
}

}  // namespace

std::string_view NameOf(ResourceType type) {
  switch (type) {
    case ResourceType::kCharger: return "charger";
    case ResourceType::kFato: return "fato";
    case ResourceType::kStand: return "stand";
  }
  return "";
}

std::string_view NameOf(OperationalState state) {
  switch (state) {
    case OperationalState::kAvailable: return "available";
    case OperationalState::kClosed: return "closed";
    case OperationalState::kMaintenance: return "maintenance";
    case OperationalState::kUnknown: return "unknown";
  }
  return "";
}

ResourceType ResourceTypeOf(std::string_view name) {
  for (const ResourceType type : kResourceTypes) {
    if (NameOf(type) == name) return type;
  }
  throw std::invalid_argument("unsupported resource_type: " + std::string(name));
}

OperationalState OperationalStateOf(std::string_view name) {
  for (const OperationalState state : kOperationalStates) {
    if (NameOf(state) == name) return state;
  }
  throw std::invalid_argument("unsupported operational_state: " + std::string(name));
}

void VertiportResourceState::Validate() const {
  if (resource_id.empty()) throw std::invalid_argument("resource_id is required");
  if (revision < 0) throw std::invalid_argument("resource revision must be a non-negative integer");
}

Json VertiportResourceState::ToRecord() const {
  return Json::Object({{"resource_id", resource_id},
                       {"resource_type", NameOf(resource_type)},
                       {"operational_state", NameOf(operational_state)},
                       {"occupant_id", OrNull(occupant_id)},
                       {"reservation_id", OrNull(reservation_id)},
                       {"revision", revision}});
}

void VertiportResourceReport::Validate() const {
  if (schema_version != kVertiportReportSchemaVersion) {
    throw std::invalid_argument("unsupported vertiport resource schema: " + std::to_string(schema_version));
  }
  if (vertiport_id.empty() || operator_id.empty()) throw std::invalid_argument("vertiport_id and operator_id are required");
  if (sequence <= 0) throw std::invalid_argument("report sequence must be a positive integer");
  RequireFinite(observed_s, "observed_s");
  RequireFinite(valid_until_s, "valid_until_s");
  if (valid_until_s < observed_s) throw std::invalid_argument("valid_until_s cannot precede observed_s");
  std::set<std::pair<ResourceType, std::string_view>> reported;
  for (const VertiportResourceState& resource : resources) {
    if (!reported.emplace(resource.resource_type, resource.resource_id).second) {
      throw std::invalid_argument("a resource may appear only once in a report");
    }
  }
}

const VertiportResourceState* VertiportResourceReport::Resource(ResourceType type, std::string_view resource_id) const {
  for (const VertiportResourceState& resource : resources) {
    if (resource.resource_type == type && resource.resource_id == resource_id) return &resource;
  }
  return nullptr;
}

bool VertiportResourceReport::UsableBy(ResourceType type, std::string_view resource_id,
                                       std::optional<std::string_view> owner) const {
  const VertiportResourceState* const resource = Resource(type, resource_id);
  const auto free = [&owner](const std::optional<std::string>& holder) { return !holder || holder == owner; };
  return resource && resource->Usable() && free(resource->occupant_id) && free(resource->reservation_id);
}

std::size_t VertiportResourceReport::UsableCount(ResourceType type) const {
  std::size_t count = 0;
  for (const VertiportResourceState& resource : resources) count += resource.resource_type == type && resource.Usable();
  return count;
}

std::vector<VertiportResourceReport::Holder> VertiportResourceReport::Occupants(ResourceType type) const {
  return HoldersOf(*this, type, &VertiportResourceState::occupant_id);
}

std::vector<VertiportResourceReport::Holder> VertiportResourceReport::Reservations(ResourceType type) const {
  return HoldersOf(*this, type, &VertiportResourceState::reservation_id);
}

Json VertiportResourceReport::ToRecord() const {
  Json::List states;
  states.reserve(resources.size());
  for (const VertiportResourceState& resource : resources) states.push_back(resource.ToRecord());
  return Json::Object({{"schema_version", schema_version},
                       {"message_type", "vertiport_resource_report"},
                       {"vertiport_id", vertiport_id},
                       {"operator_id", operator_id},
                       {"sequence", sequence},
                       {"observed_s", observed_s},
                       {"valid_until_s", valid_until_s},
                       {"resources", std::move(states)}});
}

}  // namespace aerodt::engine::contracts
