#include "aerodt/engine/simulation/stand_tables.hpp"

#include <algorithm>
#include <limits>
#include <stdexcept>
#include <string_view>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using contracts::ResourceType;
using contracts::VertiportResourceState;

constexpr double kInfinity = std::numeric_limits<double>::infinity();

[[noreturn]] void Refuse(const std::string& vertiport, const std::string& stand, std::string_view why) {
  throw std::invalid_argument("주기장 " + vertiport + "/" + stand + " " + std::string(why));
}

// Nobody, or the one in question.
[[nodiscard]] bool IsFreeFor(const std::optional<std::string>& holder, const std::optional<std::string>& wanted) {
  return !holder || holder == wanted;
}

[[nodiscard]] std::vector<HeldResource> RowsOf(const LocalStandTable::Holders& holders) {
  std::vector<HeldResource> rows;
  rows.reserve(holders.Size());
  for (const auto& [key, holder] : holders) rows.push_back({key.first, key.second, holder});
  return rows;
}

[[nodiscard]] std::optional<std::string> HolderOf(const LocalStandTable::Holders& holders, const std::string& vertiport,
                                                  const std::string& stand) {
  const std::string* const holder = holders.Find({vertiport, stand});
  return holder ? std::optional(*holder) : std::nullopt;
}

}  // namespace

// ---- reports -----------------------------------------------------------------------------------------------------------

void VertiportResourceMonitor::Advance(double now_s) { now_s_ = foundation::numeric::MaxOf(now_s_, now_s); }

void VertiportResourceMonitor::ForgetAnswers() {
  for (auto& list : occupants_) list.known = false;
  for (auto& list : reservations_) list.known = false;
}

bool VertiportResourceMonitor::Take(const Report& report) {
  if (Report* const known = reports_.Find(report->vertiport_id)) {
    if (report->sequence <= (*known)->sequence) return false;
    *known = report;
  } else {
    reports_.Set(report->vertiport_id, report);
  }
  ++mutations_;
  ForgetAnswers();
  Advance(report->observed_s);
  return true;
}

void VertiportResourceMonitor::Clear() {
  reports_.Clear();
  ++mutations_;
  ForgetAnswers();
  now_s_ = 0.0;
}

VertiportResourceMonitor::Report VertiportResourceMonitor::Latest(const std::string& vertiport,
                                                                  std::optional<double> now_s) const {
  const Report* const report = reports_.Find(vertiport);
  if (!report || now_s.value_or(now_s_) > (*report)->valid_until_s) return nullptr;
  return *report;
}

const VertiportResourceState* VertiportResourceMonitor::Resource(const std::string& vertiport, ResourceType type,
                                                                 const std::string& resource_id,
                                                                 std::optional<double> now_s) const {
  const Report report = Latest(vertiport, now_s);
  return report ? report->Resource(type, resource_id) : nullptr;
}

bool VertiportResourceMonitor::OutOfService(const std::string& vertiport, ResourceType type, const std::string& resource_id,
                                            std::optional<double> now_s) const {
  const VertiportResourceState* const reported = Resource(vertiport, type, resource_id, now_s);
  return reported && !reported->Usable();
}

bool VertiportResourceMonitor::Usable(const std::string& vertiport, ResourceType type, const std::string& resource_id,
                                      const std::optional<std::string>& owner, std::optional<double> now_s) const {
  const Report report = Latest(vertiport, now_s);
  return report && report->UsableBy(type, resource_id, owner);
}

const VertiportResourceMonitor::HeldList& VertiportResourceMonitor::Held(HeldList& list, ResourceType type, bool reservations,
                                                                         double now_s) const {
  if (list.known && list.after_s < now_s && now_s <= list.until_s) return list;
  list = {.known = true, .after_s = -kInfinity, .until_s = kInfinity, .rows = {}};
  for (const auto& [vertiport, report] : reports_) {
    if (now_s > report->valid_until_s) {
      list.after_s = std::max(list.after_s, report->valid_until_s);
      continue;
    }
    list.until_s = std::min(list.until_s, report->valid_until_s);
    for (const auto& [resource_id, holder] : reservations ? report->Reservations(type) : report->Occupants(type)) {
      list.rows.push_back({vertiport, std::string(resource_id), std::string(holder)});
    }
  }
  return list;
}

std::vector<HeldResource> VertiportResourceMonitor::Occupants(ResourceType type, std::optional<double> now_s) const {
  return Held(occupants_[static_cast<std::size_t>(type)], type, false, now_s.value_or(now_s_)).rows;
}

std::vector<HeldResource> VertiportResourceMonitor::Reservations(ResourceType type, std::optional<double> now_s) const {
  return Held(reservations_[static_cast<std::size_t>(type)], type, true, now_s.value_or(now_s_)).rows;
}

// ---- a table of its own ------------------------------------------------------------------------------------------------

std::optional<std::string> StandTable::FirstFree(const std::string& vertiport, std::span<const std::string> stands,
                                                 const std::optional<std::string>& flight_id) const {
  for (const std::string& stand : stands) {
    if (Free(vertiport, stand, flight_id)) return stand;
  }
  return std::nullopt;
}

std::optional<std::string> LocalStandTable::Occupant(const std::string& vertiport, const std::string& stand) const {
  return HolderOf(by_stand, vertiport, stand);
}

std::optional<std::string> LocalStandTable::Reservation(const std::string& vertiport, const std::string& stand) const {
  return HolderOf(reserved, vertiport, stand);
}

bool LocalStandTable::Free(const std::string& vertiport, const std::string& stand,
                           const std::optional<std::string>& flight_id) const {
  return IsFreeFor(Occupant(vertiport, stand), flight_id) && IsFreeFor(Reservation(vertiport, stand), flight_id);
}

void LocalStandTable::Reserve(const std::string& vertiport, const std::string& stand, const std::string& flight_id) {
  if (!Free(vertiport, stand, flight_id)) Refuse(vertiport, stand, "점유 또는 예약 중");
  reserved.Set({vertiport, stand}, flight_id);
}

void LocalStandTable::ReserveFuture(const std::string& vertiport, const std::string& stand, const std::string& flight_id,
                                    const std::optional<std::string>& expected_departure) {
  if (!expected_departure || Occupant(vertiport, stand) != expected_departure ||
      !IsFreeFor(Reservation(vertiport, stand), flight_id)) {
    throw std::invalid_argument("출발편 또는 주기장 선예약이 변경되었습니다");
  }
  reserved.Set({vertiport, stand}, flight_id);
}

void LocalStandTable::Unreserve(const std::string& vertiport, const std::string& stand, const std::string& flight_id) {
  if (Reservation(vertiport, stand) == flight_id) reserved.Erase({vertiport, stand});
}

void LocalStandTable::Occupy(const std::string& vertiport, const std::string& stand, const std::string& aircraft_id) {
  if (!IsFreeFor(Occupant(vertiport, stand), aircraft_id)) Refuse(vertiport, stand, "실제 기체 점유 중");
  by_stand.Set({vertiport, stand}, aircraft_id);
}

void LocalStandTable::OccupyReserved(const std::string& vertiport, const std::string& stand, const std::string& flight_id,
                                     const std::string& aircraft_id) {
  if (!IsFreeFor(Occupant(vertiport, stand), aircraft_id) || !IsFreeFor(Reservation(vertiport, stand), flight_id)) {
    Refuse(vertiport, stand, "점유 또는 다른 비행 예약 중");
  }
  Occupy(vertiport, stand, aircraft_id);
  Unreserve(vertiport, stand, flight_id);
}

void LocalStandTable::Leave(const std::string& vertiport, const std::string& stand,
                            const std::optional<std::string>& aircraft_id) {
  const auto held = Occupant(vertiport, stand);
  if (held && (!aircraft_id || held == aircraft_id)) by_stand.Erase({vertiport, stand});
}

std::vector<HeldResource> LocalStandTable::Occupants() const { return RowsOf(by_stand); }
std::vector<HeldResource> LocalStandTable::Reservations() const { return RowsOf(reserved); }

// ---- the operators' stands ---------------------------------------------------------------------------------------------

const VertiportResourceState* ReportedStandTable::Find(const std::string& vertiport, const std::string& stand) const {
  return monitor_->Resource(vertiport, ResourceType::kStand, stand);
}

std::int64_t ReportedStandTable::RevisionOf(const std::string& vertiport, const std::string& stand) const {
  const VertiportResourceState* const resource = Find(vertiport, stand);
  if (!resource) Refuse(vertiport, stand, "상태 미수신");
  return resource->revision;
}

std::optional<std::string> ReportedStandTable::Occupant(const std::string& vertiport, const std::string& stand) const {
  const VertiportResourceState* const resource = Find(vertiport, stand);
  return resource ? resource->occupant_id : std::nullopt;
}

std::optional<std::string> ReportedStandTable::Reservation(const std::string& vertiport, const std::string& stand) const {
  const VertiportResourceState* const resource = Find(vertiport, stand);
  return resource ? resource->reservation_id : std::nullopt;
}

bool ReportedStandTable::Free(const std::string& vertiport, const std::string& stand,
                              const std::optional<std::string>& flight_id) const {
  return monitor_->Usable(vertiport, ResourceType::kStand, stand, flight_id);
}

void ReportedStandTable::Reserve(const std::string& vertiport, const std::string& stand, const std::string& flight_id) {
  operators_->Reserve(vertiport, ResourceType::kStand, stand, flight_id, std::nullopt, RevisionOf(vertiport, stand));
}

void ReportedStandTable::ReserveFuture(const std::string& vertiport, const std::string& stand, const std::string& flight_id,
                                       const std::optional<std::string>& expected_departure) {
  operators_->Reserve(vertiport, ResourceType::kStand, stand, flight_id, expected_departure, RevisionOf(vertiport, stand));
}

void ReportedStandTable::Unreserve(const std::string& vertiport, const std::string& stand, const std::string& flight_id) {
  operators_->ReleaseReservation(vertiport, ResourceType::kStand, stand, flight_id);
}

void ReportedStandTable::Occupy(const std::string& vertiport, const std::string& stand, const std::string& aircraft_id) {
  const VertiportResourceState* const resource = Find(vertiport, stand);
  if (!resource || !resource->Usable()) Refuse(vertiport, stand, "상태 미수신 또는 사용 불가");
  if (!IsFreeFor(resource->occupant_id, aircraft_id)) Refuse(vertiport, stand, "실제 기체 점유 중");
  operators_->ObserveOccupancy(vertiport, ResourceType::kStand, stand, aircraft_id);
}

void ReportedStandTable::OccupyReserved(const std::string& vertiport, const std::string& stand, const std::string& flight_id,
                                        const std::string& aircraft_id) {
  operators_->OccupyReserved(vertiport, ResourceType::kStand, stand, flight_id, aircraft_id, RevisionOf(vertiport, stand));
}

void ReportedStandTable::Leave(const std::string& vertiport, const std::string& stand,
                               const std::optional<std::string>& aircraft_id) {
  const VertiportResourceState* const resource = Find(vertiport, stand);
  if (resource && resource->occupant_id && (!aircraft_id || resource->occupant_id == aircraft_id)) {
    operators_->ObserveOccupancy(vertiport, ResourceType::kStand, stand, std::nullopt);
  }
}

std::vector<HeldResource> ReportedStandTable::Occupants() const { return monitor_->Occupants(ResourceType::kStand); }
std::vector<HeldResource> ReportedStandTable::Reservations() const { return monitor_->Reservations(ResourceType::kStand); }

}  // namespace aerodt::engine::simulation
