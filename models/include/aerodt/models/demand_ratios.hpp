#pragma once

// How much of a day's demand belongs to each vertiport.
//
// A day's total trips have to be shared out between the decks before anything can be scheduled: 강남 carries more than 미아,
// and departures are not the same shape as arrivals. Whoever builds the schedule needs those two shares per deck, and this is
// where they come from.
//
// The numbers below were handed over as two files of Seoul travel-demand shares (departure and arrival), one row per district.
// They are shares of *all* Seoul demand, so the seventeen rows sum to 0.803 rather than to 1: the rest belongs to places no
// vertiport was placed at. That is why nothing here treats them as probabilities. They are weights, and the shares are worked
// out from whichever decks are actually in scope.
//
// The operator does not read 0.047. Read as a share of all Seoul demand, four decimal places is a number nobody can hold two of
// in their head, and it means nothing without the total. So the panel shows each deck as a weight against the average deck:
// 100% is an average one, 강남 is 210%, 용산 is 50%. Ten per cent steps, because the third significant figure of a demand
// forecast is not something anybody should be adjusting.
//
// Nothing here builds a schedule. It answers what the shares are, and the request carries them to whoever does
// (`DeckShare` in demand_profile.hpp).

#include <array>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::models {

inline constexpr std::string_view kDemandRatiosSource =
    "서울시 통행 수요 기반 출발, 도착 비율 (외부 제공, 2026-09-10 수신)";

// One row of the two files. The vertiports were placed under the shorter name of the same district, so a row is matched to a
// deck by that name rather than by an id that neither file knows.
struct ReferenceDemand {
  std::string_view source;  // the district, as the files name it, with their middle dot
  std::string_view place;   // the place inside it where the deck stands, as the map names it
  double departure_share;
  double arrival_share;
};

inline constexpr std::array<ReferenceDemand, 17> kReferenceDemand{{
    {"영등포\u00B7여의도", "여의도", 0.047, 0.045},
    {"잠실", "잠실", 0.055, 0.049},
    {"상암\u00B7수색", "상암", 0.026, 0.028},
    {"용산", "용산", 0.025, 0.023},
    {"목동", "목동", 0.074, 0.074},
    {"미아", "미아", 0.028, 0.032},
    {"봉천", "봉천", 0.038, 0.036},
    {"사당\u00B7이수", "사당", 0.041, 0.040},
    {"성수", "성수", 0.050, 0.061},
    {"연신내\u00B7불광", "연신내", 0.030, 0.032},
    {"천호\u00B7길동", "천호", 0.063, 0.069},
    {"광화문", "광화문", 0.055, 0.048},
    {"강남", "강남", 0.098, 0.075},
    {"가산\u00B7대림", "가산", 0.046, 0.047},
    {"마곡", "마곡", 0.048, 0.057},
    {"망우", "망우", 0.031, 0.040},
    {"수서\u00B7문정", "수서", 0.048, 0.047},
}};

// What the operator adjusts, in percent of an average deck. 0 means the deck neither sends nor receives. The ceiling is well
// above anything in the reference so a hub can be tried without the control running out.
inline constexpr std::int64_t kDeckWeightDefault = 100;
inline constexpr std::int64_t kDeckWeightStep = 10;
inline constexpr std::int64_t kDeckWeightMin = 0;
inline constexpr std::int64_t kDeckWeightMax = 300;

struct DeckWeights {
  std::int64_t departure{kDeckWeightDefault};
  std::int64_t arrival{kDeckWeightDefault};
};

// The share an average deck in the reference carries, of those that carry any.
[[nodiscard]] double AverageShare(std::span<const double> shares);

// An operator's number, held to the range and the step it is shown in. Refuses what is not finite.
//
// Halves go upward. Rounding them to even would send 125 to 120 and 135 to 140, which is correct arithmetic and indefensible on
// a spinner: the operator types a number and watches it go the wrong way for no reason they can see. The browser rounds halves
// upward too, so this also keeps the two sides of the control agreeing about the same number.
[[nodiscard]] std::int64_t ClampDeckWeight(double percent);
// A reference share as a weight against the average deck, in whole steps. No share, or no average, is an average deck.
[[nodiscard]] std::int64_t DeckWeightOf(std::optional<double> share, std::optional<double> average);

// Where a deck starts. One the files say nothing about is not guessed at: it starts at the average, without a row, so the panel
// can say the number came from us rather than from the forecast.
struct DeckDefaults {
  const ReferenceDemand* reference{};
  DeckWeights weights;
};
[[nodiscard]] DeckDefaults DefaultsOfPlace(std::string_view place);

// One number for each deck in scope, in the order of the scope.
using DeckValues = foundation::records::OrderedMap<std::string, double>;
using DeckWeightTable = foundation::records::OrderedMap<std::string, DeckWeights>;

// The operator's weights as the shares a scheduler consumes.
//
// The shares are normalised over the decks in scope, which is the right denominator: the reference covers all of Seoul, the day
// being built covers these decks. Every deck at zero would leave nothing to share out. That is a setting the operator can
// reach, so it answers zero shares rather than dividing by it, and the caller reports it as the empty day it is.
[[nodiscard]] DeckValues SharesOfWeights(const DeckValues& weights);

struct DeckWeightRow {
  std::string vertiport;
  std::string name;
  DeckWeights weights;
  double departure_share{};  // six decimals
  double arrival_share{};
};

// What the summary window reads out: the busiest decks, and how uneven it is.
struct DeckWeightSummary {
  std::vector<DeckWeightRow> rows;  // the deck that carries the most first
  std::string busiest;
  std::string quietest;             // of those that are not switched off
  std::vector<std::string> silent;  // switched off
  bool even{true};                  // nothing is shaping the day
};
// A deck without a name goes by its id.
[[nodiscard]] DeckWeightSummary SummaryOfWeights(const DeckWeightTable& weights,
                                                 const foundation::records::OrderedMap<std::string, std::string>& names);

}  // namespace aerodt::models
