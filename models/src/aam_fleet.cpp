#include "aerodt/models/aam_fleet.hpp"

#include <algorithm>
#include <tuple>
#include <unordered_map>
#include <unordered_set>

namespace aerodt::models {

using foundation::records::Json;
using foundation::records::MissingField;

const AamModel* FleetCatalog::Find(std::string_view asset_id) const {
  const auto found =
      std::find_if(models_.begin(), models_.end(), [&](const AamModel& model) { return model.asset_id == asset_id; });
  return found == models_.end() ? nullptr : &*found;
}

const AamModel& FleetCatalog::At(std::string_view asset_id) const {
  const AamModel* const model = Find(asset_id);
  if (!model) throw MissingField(std::string(asset_id));
  return *model;
}

bool Fits(const DeckMarkings& deck, double extent_m, std::string_view stand, std::string_view fato) {
  if (extent_m > deck.design_d_m) return false;
  // Ratios follow the vertiport layout. Allow for rounded drawing coordinates.
  const auto wide_enough = [extent_m](double radius_m, double scale) { return !(radius_m + 0.005 < scale * extent_m); };
  if (!stand.empty() && !deck.gates.empty()) {
    const auto gate = std::find_if(deck.gates.begin(), deck.gates.end(), [&](const auto& item) { return item.id == stand; });
    if (gate == deck.gates.end() || !wide_enough(gate->radius_m, 0.6)) return false;
  }
  if (!fato.empty() && !deck.fatos.empty()) {
    const auto pad = std::find_if(deck.fatos.begin(), deck.fatos.end(), [&](const auto& item) { return item.id == fato; });
    if (pad == deck.fatos.end() || !wide_enough(pad->radius_m, 0.75) || !wide_enough(pad->tlof_radius_m, 0.415)) return false;
  }
  return true;
}

ModelOfTail AssignModels(const FleetCatalog& catalog, std::span<const FleetPlace> places, const DeckTable& decks,
                         std::span<const std::pair<std::string, std::string>> links) {
  std::unordered_map<std::string_view, std::vector<const DeckMarkings*>> connected;  // the decks a flight can go to
  for (const auto& [origin, destination] : links) {
    if (const DeckMarkings* const deck = decks.Find(destination)) connected[origin].push_back(deck);
  }

  std::unordered_map<std::string_view, std::int64_t> counts;
  ModelOfTail assigned;
  for (const FleetPlace& place : places) {
    std::vector<const AamModel*> options;
    for (const AamModel& model : catalog.Models()) {
      if (model.seats != place.seats) continue;
      const DeckMarkings* const deck = decks.Find(place.vertiport);
      if (!deck) throw MissingField(place.vertiport);
      if (Fits(*deck, model.extent_m, place.stand)) options.push_back(&model);
    }
    if (options.empty()) continue;

    const auto& goals = connected[place.vertiport];
    std::vector<const AamModel*> reachable;
    std::copy_if(options.begin(), options.end(), std::back_inserter(reachable), [&](const AamModel* model) {
      return std::any_of(goals.begin(), goals.end(), [&](const DeckMarkings* goal) { return Fits(*goal, model->extent_m); });
    });
    if (!reachable.empty()) options = std::move(reachable);

    const auto weight_of = [&](std::string_view asset_id) -> std::int64_t {
      if (asset_id == "kp2a" || asset_id == "joby_s4") return 2;
      if (asset_id == "amvlab_evtol") return std::max<std::int64_t>(1, static_cast<std::int64_t>(options.size()) - 1);
      return 1;
    };
    const auto rank = [&](const AamModel* model) {
      const std::int64_t weight = weight_of(model->asset_id);
      const auto count = counts.find(model->asset_id);
      const double used = count == counts.end() ? 0.0 : static_cast<double>(count->second);
      return std::tuple(used / static_cast<double>(weight), -weight, std::string_view(model->asset_id));
    };
    const AamModel* const chosen = *std::min_element(options.begin(), options.end(),
                                                     [&](const AamModel* a, const AamModel* b) { return rank(a) < rank(b); });
    assigned.Set(place.aircraft_id, chosen->asset_id);
    ++counts[chosen->asset_id];
  }
  return assigned;
}

std::vector<ModelShare> FleetBreakdown(const FleetCatalog& catalog, const ModelOfTail& inventory,
                                       std::span<const ServedFlight> flights) {
  std::vector<ModelShare> shares;
  std::unordered_map<std::string_view, std::size_t> share_of;  // by asset_id
  for (const auto& entry : inventory) {
    const auto [place, added] = share_of.try_emplace(entry.second, shares.size());
    if (added) shares.emplace_back().model = catalog.At(entry.second);
    ++shares[place->second].aircraft;
  }
  std::unordered_set<std::string_view> used;
  for (const ServedFlight& flight : flights) {
    const std::string* const asset = inventory.Find(std::string(flight.aircraft_id));
    if (!asset) throw MissingField(std::string(flight.aircraft_id));
    ModelShare& share = shares[share_of.at(*asset)];
    ++share.flights;
    share.passengers += flight.passengers;
    share.carrier_flights += flight.on_carrier ? 1 : 0;
    if (used.insert(flight.aircraft_id).second) ++share.used_aircraft;
  }
  std::stable_sort(shares.begin(), shares.end(), [](const ModelShare& a, const ModelShare& b) {
    return std::tuple(a.model.seats, -a.flights, std::string_view(a.model.name)) <
           std::tuple(b.model.seats, -b.flights, std::string_view(b.model.name));
  });
  return shares;
}

Json ToRecord(const ModelShare& share, bool with_carriers) {
  Json::Record record;
  record.Append("asset_id", share.model.asset_id);
  record.Append("seats", share.model.seats);
  record.Append("extent_m", share.model.extent_m);
  record.Append("flight_model", share.model.flight_model);
  record.Append("name", share.model.name);
  record.Append("aircraft", share.aircraft);
  record.Append("used_aircraft", share.used_aircraft);
  record.Append("flights", share.flights);
  record.Append("passengers", share.passengers);
  if (with_carriers) record.Append("carrier_flights", share.carrier_flights);
  return Json(std::move(record));
}

}  // namespace aerodt::models
