#include "aerodt/models/demand_ratios.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

namespace numeric = foundation::numeric;

double AverageShare(std::span<const double> shares) {
  numeric::CompensatedSum total;
  std::size_t carrying = 0;
  for (const double share : shares) {
    if (!(share > 0.0)) continue;
    total.Add(share);
    ++carrying;
  }
  return carrying != 0 ? total.Value() / static_cast<double>(carrying) : 0.0;
}

std::int64_t ClampDeckWeight(double percent) {
  if (std::isnan(percent)) throw std::invalid_argument("cannot convert float NaN to integer");
  if (std::isinf(percent)) throw std::overflow_error("cannot convert float infinity to integer");
  constexpr auto kStep = static_cast<double>(kDeckWeightStep);
  const double steps = std::floor(percent / kStep + 0.5);
  constexpr double kFewest = static_cast<double>(kDeckWeightMin) / kStep;
  constexpr double kMost = static_cast<double>(kDeckWeightMax) / kStep;
  return static_cast<std::int64_t>(std::clamp(steps, kFewest, kMost)) * kDeckWeightStep;
}

std::int64_t DeckWeightOf(std::optional<double> share, std::optional<double> average) {
  if (!share || !average || *average == 0.0) return kDeckWeightDefault;
  return ClampDeckWeight(*share / *average * 100.0);
}

DeckDefaults DefaultsOfPlace(std::string_view place) {
  const auto found = std::find_if(kReferenceDemand.begin(), kReferenceDemand.end(),
                                  [&](const ReferenceDemand& row) { return row.place == place; });
  if (found == kReferenceDemand.end()) return {};
  std::array<double, kReferenceDemand.size()> departures{};
  std::array<double, kReferenceDemand.size()> arrivals{};
  for (std::size_t i = 0; i < kReferenceDemand.size(); ++i) {
    departures[i] = kReferenceDemand[i].departure_share;
    arrivals[i] = kReferenceDemand[i].arrival_share;
  }
  return {&*found,
          {DeckWeightOf(found->departure_share, AverageShare(departures)),
           DeckWeightOf(found->arrival_share, AverageShare(arrivals))}};
}

DeckValues SharesOfWeights(const DeckValues& weights) {
  const auto positive = [](double weight) { return numeric::MaxOf(0.0, weight); };
  const double total = numeric::SumOf(weights, [&](const auto& entry) { return positive(entry.second); });
  DeckValues shares;
  for (const auto& [deck, weight] : weights) shares.Set(deck, total <= 0.0 ? 0.0 : positive(weight) / total);
  return shares;
}

DeckWeightSummary SummaryOfWeights(const DeckWeightTable& weights,
                                   const foundation::records::OrderedMap<std::string, std::string>& names) {
  DeckValues departures;
  DeckValues arrivals;
  for (const auto& [deck, weight] : weights) {
    departures.Set(deck, static_cast<double>(weight.departure));
    arrivals.Set(deck, static_cast<double>(weight.arrival));
  }
  departures = SharesOfWeights(departures);
  arrivals = SharesOfWeights(arrivals);

  DeckWeightSummary summary;
  for (const auto& [deck, weight] : weights) {
    const std::string* name = names.Find(deck);
    summary.rows.push_back({deck, name != nullptr ? *name : deck, weight, numeric::RoundToDigits(departures.At(deck), 6),
                            numeric::RoundToDigits(arrivals.At(deck), 6)});
    summary.even = summary.even && weight.departure == kDeckWeightDefault && weight.arrival == kDeckWeightDefault;
  }
  std::stable_sort(summary.rows.begin(), summary.rows.end(), [](const DeckWeightRow& a, const DeckWeightRow& b) {
    return a.departure_share + a.arrival_share > b.departure_share + b.arrival_share;
  });
  for (const DeckWeightRow& row : summary.rows) {
    if (row.weights.departure == 0 && row.weights.arrival == 0) {
      summary.silent.push_back(row.name);
    } else {
      summary.quietest = row.name;
    }
  }
  if (!summary.rows.empty()) summary.busiest = summary.rows.front().name;
  return summary;
}

}  // namespace aerodt::models
