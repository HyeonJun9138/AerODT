#include "aerodt/models/network_slots.hpp"

#include <algorithm>
#include <cmath>
#include <functional>
#include <iterator>
#include <limits>
#include <mutex>
#include <set>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::models {
namespace {

using foundation::geodesy::Geodetic;

constexpr std::int64_t kNever = std::numeric_limits<std::int64_t>::max();
constexpr double kParallel = 1e-14;

[[nodiscard]] std::size_t Mixed(std::size_t seed, const std::string& text) {
  return seed ^ (std::hash<std::string>{}(text) + 0x9e3779b97f4a7c15ULL + (seed << 6) + (seed >> 2));
}

// ('taxi', 'VP001', 'G1', 'J1'), as the screens show it.
[[nodiscard]] std::string TextOf(const ResourceName& name) {
  std::string text = "(";
  for (const std::string& part : name) {
    if (text.size() > 1) text += ", ";
    text += foundation::text::Quoted(part);
  }
  return text + ")";
}

template <typename Interval>
void Insert(std::vector<Interval>& calendar, const Interval& interval) {
  calendar.insert(std::upper_bound(calendar.begin(), calendar.end(), interval), interval);
}

template <typename Interval>
void CheckOverlap(const std::vector<Interval>& calendar, const ResourceName& name) {
  const auto overlap = std::adjacent_find(calendar.begin(), calendar.end(),
                                          [](const Interval& a, const Interval& b) { return a.end_s > b.begin_s; });
  if (overlap != calendar.end()) throw std::invalid_argument("운항 자원 중복 예약 " + TextOf(name));
}

}  // namespace

// ------------------------------------------------------------------------------------------------- the resources

std::size_t ResourceTable::Hash::operator()(const ResourceName& name) const {
  std::size_t seed = name.size();
  for (const std::string& part : name) seed = Mixed(seed, part);
  return seed;
}

ResourceId ResourceTable::Of(const ResourceName& name) {
  {
    const std::shared_lock reading(mutex_);
    if (const auto known = ids_.find(name); known != ids_.end()) return known->second;
  }
  const std::unique_lock writing(mutex_);
  const auto [entry, is_new] = ids_.try_emplace(name, static_cast<ResourceId>(names_.size()));
  if (is_new) names_.push_back(name);
  return entry->second;
}

ResourceTable::Pool ResourceTable::PoolOf(const ResourceName& name, std::span<const ResourceName> members) {
  const ResourceId id = Of(name);
  {
    const std::shared_lock reading(mutex_);
    if (const auto known = pools_.find(id); known != pools_.end()) return {id, &known->second};
  }
  std::vector<ResourceId> ids;
  for (const ResourceName& member : members) ids.push_back(Of(member));
  const std::unique_lock writing(mutex_);
  return {id, &pools_.try_emplace(id, std::move(ids)).first->second};
}

const ResourceName& ResourceTable::NameOf(ResourceId id) const {
  const std::shared_lock reading(mutex_);
  return names_.at(id);
}

// `start_s` when the resource is free from then on for as long as the slot asks, else the first off-block after what is in the
// way.
std::int64_t ResourceBook::FreeFrom(ResourceId resource, const Slot& slot, std::int64_t start_s) const {
  if (resource >= calendars_.size()) return start_s;
  const std::vector<Booking>& bookings = calendars_[resource].bookings;
  if (bookings.empty() || bookings.back().end_s <= start_s + slot.begin_s) return start_s;
  const auto next = std::lower_bound(bookings.begin(), bookings.end(), start_s + slot.end_s,
                                     [](const Booking& booking, std::int64_t end_s) { return booking.begin_s < end_s; });
  if (next == bookings.begin()) return start_s;
  const Booking& last = *std::prev(next);
  return last.end_s > start_s + slot.begin_s ? last.end_s - slot.begin_s : start_s;
}

std::int64_t ResourceBook::FreeFrom(const Slot& slot, std::int64_t start_s) const {
  if (!slot.any_of) return FreeFrom(slot.resource, slot, start_s);
  std::int64_t first_s = kNever;
  for (const ResourceId member : *slot.any_of) {
    const std::int64_t free_s = FreeFrom(member, slot, start_s);
    if (free_s == start_s) return start_s;
    first_s = std::min(first_s, free_s);
  }
  return first_s;
}

// Each leg visits two different ports, with at most one carrier job per port. Jump to the first possible release, then check
// *all* the earlier resources again, a pool with every member of it.
std::optional<ResourceBook::Opening> ResourceBook::Find(std::int64_t start_s, std::span<const Slot> slots,
                                                        double latest_s) const {
  std::size_t free = 0;  // so many of the slots are, one after the other
  while (free < slots.size()) {
    if (static_cast<double>(start_s) > latest_s) return std::nullopt;
    const std::int64_t free_s = FreeFrom(slots[free], start_s);
    if (free_s == kNever) return std::nullopt;
    if (free_s > start_s) {
      start_s = free_s;
      free = 0;
    } else {
      ++free;
    }
  }
  if (static_cast<double>(start_s) > latest_s) return std::nullopt;
  Opening opening{start_s, {slots.begin(), slots.end()}};
  for (Slot& slot : opening.slots) {
    if (!slot.any_of) continue;
    slot.resource = *std::find_if(slot.any_of->begin(), slot.any_of->end(),
                                  [&](ResourceId member) { return FreeFrom(member, slot, start_s) == start_s; });
    slot.any_of = nullptr;
  }
  return opening;
}

ResourceBook::Calendar& ResourceBook::CalendarOf(ResourceId resource) {
  if (resource >= calendars_.size()) calendars_.resize(static_cast<std::size_t>(resource) + 1);
  Calendar& calendar = calendars_[resource];
  if (!calendar.used) used_.push_back(resource);
  calendar.used = true;
  return calendar;
}

void ResourceBook::Reserve(std::int64_t start_s, std::span<const Slot> slots) {
  for (const Slot& slot : slots)
    Insert(CalendarOf(slot.resource).bookings, Booking{start_s + slot.begin_s, start_s + slot.end_s});
}

void ResourceBook::Undo(std::int64_t start_s, std::span<const Slot> slots) {
  for (const Slot& slot : slots) {
    std::vector<Booking>& bookings = CalendarOf(slot.resource).bookings;
    const Booking booking{start_s + slot.begin_s, start_s + slot.end_s};
    const auto place = std::lower_bound(bookings.begin(), bookings.end(), booking);
    if (place == bookings.end() || *place != booking) throw std::out_of_range("this slot was not reserved");
    bookings.erase(place);
  }
}

double ResourceBook::Charge(std::string_view vertiport, std::string_view stand, double connected_s, double departure_s,
                            double recovery_s) {
  if (connected_s >= departure_s) return 0.0;
  const ResourceId charger = resources_->Of({"charger", std::string(vertiport), std::string(stand)});
  const auto [entry, is_new] = connections_.try_emplace(charger);
  if (is_new) used_.push_back(charger);
  Insert(entry->second, Connection{connected_s, departure_s});
  return std::max(0.0, departure_s - recovery_s - connected_s);
}

foundation::records::OrderedMap<std::string, std::int64_t> ResourceBook::Audit() const {
  foundation::records::OrderedMap<std::string, std::int64_t> counts;
  for (const ResourceId resource : used_) {
    const ResourceName& name = resources_->NameOf(resource);
    const auto charger = connections_.find(resource);
    if (charger != connections_.end()) {
      CheckOverlap(charger->second, name);
      counts[name.front()] += std::ssize(charger->second);
    } else {
      CheckOverlap(calendars_[resource].bookings, name);
      counts[name.front()] += std::ssize(calendars_[resource].bookings);
    }
  }
  return counts;
}

// ------------------------------------------------------------------------------------------------- where links cross

std::size_t NetworkLink::Hash::operator()(const NetworkLink& link) const { return Mixed(Mixed(0, link.from), link.to); }

foundation::records::OrderedMap<NetworkLink, std::vector<LinkCrossing>, NetworkLink::Hash> CrossingsOf(
    std::span<const NetworkLink> links, const WaypointPlaces& places) {
  std::set<NetworkLink> each;  // once, whatever its direction
  for (const NetworkLink& link : links) {
    if (places.contains(link.from) && places.contains(link.to))
      each.insert(link.to < link.from ? NetworkLink{link.to, link.from} : link);
  }
  // Every pair is looked at, so not by comparing names: a node is where it is kept.
  struct Placed {
    const NetworkLink* link;
    const Geodetic* from;
    const Geodetic* to;
  };
  std::vector<Placed> placed;
  for (const NetworkLink& link : each) placed.push_back({&link, &places.at(link.from), &places.at(link.to)});

  foundation::records::OrderedMap<NetworkLink, std::vector<LinkCrossing>, NetworkLink::Hash> result;
  const auto add = [&](const NetworkLink& link, const ResourceName& resource, double fraction) {
    result[link].push_back({resource, fraction});
    result[NetworkLink{link.to, link.from}].push_back({resource, 1 - fraction});
  };
  for (std::size_t i = 0; i < placed.size(); ++i) {
    const auto& [one, a, b] = placed[i];
    const double dx = b->latitude_deg - a->latitude_deg;
    const double dy = b->longitude_deg - a->longitude_deg;
    for (std::size_t j = i + 1; j < placed.size(); ++j) {
      const auto& [other, c, d] = placed[j];
      if (a == c || a == d || b == c || b == d) continue;
      const double ex = d->latitude_deg - c->latitude_deg;
      const double ey = d->longitude_deg - c->longitude_deg;
      const double determinant = dx * ey - dy * ex;
      if (std::abs(determinant) < kParallel) continue;
      const double u = c->latitude_deg - a->latitude_deg;
      const double v = c->longitude_deg - a->longitude_deg;
      const double t = (u * ey - v * ex) / determinant;
      const double s = (u * dy - v * dx) / determinant;
      if (!(0 < t && t < 1 && 0 < s && s < 1)) continue;
      const ResourceName crossing{"crossing", one->from, one->to, other->from, other->to};
      add(*one, crossing, t);
      add(*other, crossing, s);
    }
  }
  return result;
}

}  // namespace aerodt::models
