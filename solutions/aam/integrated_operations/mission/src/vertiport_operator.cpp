#include "aerodt/solutions/aam/mission/vertiport_operator.hpp"

#include <algorithm>
#include <set>
#include <stdexcept>
#include <tuple>
#include <utility>

namespace aerodt::solutions::aam::mission {

using engine::contracts::ArrivalGateChoice;
using engine::contracts::ArrivalGateOffer;
using engine::contracts::NameOf;
using engine::contracts::VertiportResourceReport;

VertiportOperator::VertiportOperator(const VertiportFacility& facility, std::string operator_id, double report_ttl_s)
    : vertiport_id_(facility.vertiport_id),
      operator_id_(operator_id.empty() ? "vertiport:" + facility.vertiport_id : std::move(operator_id)),
      report_ttl_s_(report_ttl_s) {
  if (vertiport_id_.empty()) throw std::invalid_argument("vertiport_id is required");
  const auto place = [](const Resource& resource) { return std::tie(resource.resource_type, resource.resource_id); };
  for (const auto& [type, identifiers] : {std::pair(ResourceType::kCharger, &facility.chargers),
                                          std::pair(ResourceType::kFato, &facility.fatos),
                                          std::pair(ResourceType::kStand, &facility.stands)}) {
    for (const std::string& identifier : *identifiers) {
      Resource& resource = resources_.emplace_back();
      resource.resource_id = identifier;
      resource.resource_type = type;
    }
  }
  std::ranges::sort(resources_, {}, place);
  const auto repeated = std::ranges::unique(resources_, {}, place);
  resources_.erase(repeated.begin(), repeated.end());
}

std::vector<std::string> VertiportOperator::ResourceIds(ResourceType type) const {
  std::vector<std::string> identifiers;
  for (const Resource& resource : resources_) {
    if (resource.resource_type == type) identifiers.push_back(resource.resource_id);
  }
  return identifiers;
}

std::size_t VertiportOperator::IndexOf(ResourceType type, std::string_view resource_id) const {
  for (std::size_t index = 0; index < resources_.size(); ++index) {
    if (resources_[index].resource_type == type && resources_[index].resource_id == resource_id) return index;
  }
  throw foundation::records::MissingField("unknown " + std::string(NameOf(type)) + " resource " + vertiport_id_ + "/" +
                                          std::string(resource_id));
}

void VertiportOperator::Refuse(const Resource& resource, const char* reason) const {
  throw std::invalid_argument(vertiport_id_ + "/" + resource.resource_id + " " + reason);
}

void VertiportOperator::RequireUsable(const Resource& resource, std::optional<std::int64_t> expected_revision) const {
  if (expected_revision && resource.revision != *expected_revision) Refuse(resource, "자원 revision 변경");
  if (!resource.Usable()) Refuse(resource, "사용 불가");
}

void VertiportOperator::Subscribe(Listener listener) {
  const auto same = [&listener](const Listener& known) { return known->IsSame(*listener); };
  if (std::ranges::none_of(listeners_, same)) listeners_.push_back(std::move(listener));
}

VertiportOperator::Report VertiportOperator::Publish(std::optional<double> now_s) {
  if (now_s) now_s_ = *now_s;
  ++sequence_;
  last_report_s_ = now_s_;
  auto report = std::make_shared<VertiportResourceReport>();
  report->vertiport_id = vertiport_id_;
  report->operator_id = operator_id_;
  report->sequence = sequence_;
  report->observed_s = now_s_;
  report->valid_until_s = now_s_ + report_ttl_s_;
  report->resources = resources_;
  report->Validate();
  const std::vector<Listener> listening = listeners_;  // a listener may send commands, or bring another one
  for (const Listener& listener : listening) listener->Ingest(report);
  return report;
}

VertiportOperator::Report VertiportOperator::Heartbeat(double now_s) {
  now_s_ = now_s;
  return now_s_ - last_report_s_ >= std::min(kHeartbeatS, report_ttl_s_ / 2) ? Publish() : nullptr;
}

VertiportOperator::Report VertiportOperator::ResetObservations(double now_s) {
  for (Resource& resource : resources_) {
    if (!resource.occupant_id && !resource.reservation_id) continue;
    resource.occupant_id.reset();
    resource.reservation_id.reset();
    ++resource.revision;
  }
  return Publish(now_s);
}

VertiportOperator::Report VertiportOperator::SetOperationalState(ResourceType type, std::string_view resource_id,
                                                                 OperationalState state, std::optional<double> now_s) {
  Resource& resource = resources_[IndexOf(type, resource_id)];
  if (resource.operational_state != state) {
    resource.operational_state = state;
    ++resource.revision;
  }
  return Publish(now_s);
}

VertiportOperator::Report VertiportOperator::ObserveOccupancy(ResourceType type, std::string_view resource_id,
                                                              const std::optional<std::string>& occupant_id,
                                                              std::optional<double> now_s) {
  Resource& resource = resources_[IndexOf(type, resource_id)];
  if (resource.occupant_id != occupant_id) {
    resource.occupant_id = occupant_id;
    ++resource.revision;
  }
  return Publish(now_s);
}

VertiportOperator::Report VertiportOperator::Reserve(ResourceType type, std::string_view resource_id, const std::string& flight_id,
                                                     const std::optional<std::string>& expected_occupant,
                                                     std::optional<std::int64_t> expected_revision, std::optional<double> now_s) {
  Resource& resource = resources_[IndexOf(type, resource_id)];
  RequireUsable(resource, expected_revision);
  if (resource.reservation_id && resource.reservation_id != flight_id) Refuse(resource, "다른 비행 예약 중");
  if (!expected_occupant) {
    if (resource.occupant_id && resource.occupant_id != flight_id) Refuse(resource, "실제 기체 점유 중");
  } else if (resource.occupant_id != expected_occupant) {
    throw std::invalid_argument("출발편 또는 자원 점유가 변경되었습니다");
  }
  if (resource.reservation_id != flight_id) {
    resource.reservation_id = flight_id;
    ++resource.revision;
  }
  return Publish(now_s);
}

VertiportOperator::Report VertiportOperator::ReleaseReservation(ResourceType type, std::string_view resource_id,
                                                                const std::optional<std::string>& flight_id,
                                                                std::optional<double> now_s) {
  Resource& resource = resources_[IndexOf(type, resource_id)];
  if (resource.reservation_id && (!flight_id || resource.reservation_id == flight_id)) {
    resource.reservation_id.reset();
    ++resource.revision;
  }
  return Publish(now_s);
}

VertiportOperator::Report VertiportOperator::OccupyReserved(ResourceType type, std::string_view resource_id,
                                                            const std::optional<std::string>& flight_id,
                                                            const std::string& occupant_id,
                                                            std::optional<std::int64_t> expected_revision,
                                                            std::optional<double> now_s) {
  Resource& resource = resources_[IndexOf(type, resource_id)];
  RequireUsable(resource, expected_revision);
  if (resource.occupant_id && resource.occupant_id != occupant_id) Refuse(resource, "실제 기체 점유 중");
  if (resource.reservation_id && resource.reservation_id != flight_id) Refuse(resource, "다른 비행 예약 중");
  resource.occupant_id = occupant_id;
  resource.reservation_id.reset();
  ++resource.revision;
  return Publish(now_s);
}

ArrivalGateChoice VertiportOperator::RecommendArrivalGate(std::span<const ArrivalGateOffer> offers, bool needs_charge,
                                                          bool wants_charge, int reserve_arrivals) {
  const ArrivalGateOffer& best = offers.front();
  const ArrivalGateOffer* powered = nullptr;
  const ArrivalGateOffer* plain = nullptr;
  std::set<std::string_view> powered_stands;
  for (const ArrivalGateOffer& offer : offers) {
    if (offer.exit_access != best.exit_access) continue;
    const ArrivalGateOffer*& first = offer.charger_id ? powered : plain;
    if (!first) first = &offer;
    if (offer.charger_id) powered_stands.insert(offer.stand);
  }
  const auto choose = [&offers](const ArrivalGateOffer& offer, std::string reason) {
    return ArrivalGateChoice{static_cast<std::size_t>(&offer - offers.data()), std::move(reason)};
  };
  if (powered && plain && !needs_charge && std::ssize(powered_stands) <= reserve_arrivals) {
    return choose(*plain, "후속 저잔량 " + std::to_string(reserve_arrivals) + "편의 충전 게이트 확보");
  }
  if (!wants_charge && !needs_charge) return choose(best, {});
  if (!powered) return choose(best, "배정 게이트 충전 불가");
  return choose(*powered, std::string(needs_charge ? "예비 잔량 기준 이하" : "목표 잔량 보충") + ", 가용 충전기 " +
                              *powered->charger_id);
}

VertiportOperators::VertiportOperators(std::span<const VertiportFacility> vertiports, double report_ttl_s) {
  for (const VertiportFacility& facility : vertiports) {
    operators_[facility.vertiport_id] = std::make_shared<VertiportOperator>(facility, std::string(), report_ttl_s);
  }
}

const std::shared_ptr<VertiportOperator>& VertiportOperators::Operator(const std::string& vertiport_id) const {
  const auto* const found = operators_.Find(vertiport_id);
  if (!found) throw foundation::records::MissingField("unknown vertiport " + vertiport_id);
  return *found;
}

void VertiportOperators::ResetObservations(double now_s) {
  for (const auto& [name, facility] : operators_) facility->ResetObservations(now_s);
}

void VertiportOperators::Heartbeat(double now_s) {
  for (const auto& [name, facility] : operators_) facility->Heartbeat(now_s);
}

void VertiportOperators::ObserveOccupancy(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                                          const std::optional<std::string>& occupant_id, std::optional<double> now_s) {
  Operator(vertiport_id)->ObserveOccupancy(type, resource_id, occupant_id, now_s);
}

ArrivalGateChoice VertiportOperators::RecommendArrivalGate(const std::string& vertiport_id, std::span<const ArrivalGateOffer> offers,
                                                           bool needs_charge, bool wants_charge, int reserve_arrivals) {
  return Operator(vertiport_id)->RecommendArrivalGate(offers, needs_charge, wants_charge, reserve_arrivals);
}

void VertiportOperators::Subscribe(std::shared_ptr<engine::contracts::VertiportReportListener> listener) {
  for (const auto& [name, facility] : operators_) facility->Subscribe(listener);
}

void VertiportOperators::PublishAll(double now_s) {
  for (const auto& [name, facility] : operators_) facility->Publish(now_s);
}

void VertiportOperators::Reserve(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                                 const std::string& flight_id, const std::optional<std::string>& expected_occupant,
                                 std::optional<std::int64_t> expected_revision, std::optional<double> now_s) {
  Operator(vertiport_id)->Reserve(type, resource_id, flight_id, expected_occupant, expected_revision, now_s);
}

void VertiportOperators::ReleaseReservation(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                                            const std::optional<std::string>& flight_id, std::optional<double> now_s) {
  Operator(vertiport_id)->ReleaseReservation(type, resource_id, flight_id, now_s);
}

void VertiportOperators::OccupyReserved(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                                        const std::string& flight_id, const std::string& occupant_id,
                                        std::optional<std::int64_t> expected_revision, std::optional<double> now_s) {
  Operator(vertiport_id)->OccupyReserved(type, resource_id, flight_id, occupant_id, expected_revision, now_s);
}

}  // namespace aerodt::solutions::aam::mission
