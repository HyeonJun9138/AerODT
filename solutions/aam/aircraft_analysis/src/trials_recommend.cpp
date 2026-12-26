#include <algorithm>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/trials.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using models::electric_lab::DesignFamily;
using models::electric_lab::DesignReport;
using models::electric_lab::ElectricDesign;

namespace {

constexpr std::string_view kGoalNames[]{"range", "hover", "reserve"};

constexpr double kPropellers[]{.92, 1., 1.06, 1.13};
constexpr double kMotors[]{.88, 1., 1.18};
constexpr std::array kSpans{.96, 1., 1.08};
constexpr std::array kWingAreas{.9, 1., 1.1};
constexpr std::array kAsItIs{1.};

// Higher is better. Warnings and too little thrust cost more than the goal can bring.
double ScoreOf(const DesignReport& report, DesignGoal goal) {
  const double value = goal == DesignGoal::kRange   ? report.range_km
                       : goal == DesignGoal::kHover ? report.hover_min
                                                    : report.oei_ratio;
  return value / (1 + static_cast<double>(report.warnings.size()) * 3 +
                  foundation::numeric::MaxOf(0., 1.4 - report.thrust_weight) * 3);
}

}  // namespace

std::string_view NameOf(DesignGoal goal) { return kGoalNames[static_cast<std::size_t>(goal)]; }

DesignGoal DesignGoalNamed(std::string_view name) {
  for (const DesignGoal goal : {DesignGoal::kRange, DesignGoal::kHover, DesignGoal::kReserve}) {
    if (NameOf(goal) == name) return goal;
  }
  throw std::invalid_argument("설계 목표를 선택하세요.");
}

Recommendation Recommend(const ElectricDesign& chosen, DesignGoal goal, double rho_kgpm3, const DesignFamily& family) {
  // Another wing has another lattice solution, so all of them, this one too, are compared by the formulas.
  ElectricDesign design = chosen;
  design.lattice.reset();
  Recommendation best{.design = design, .evaluations = 1, .before = models::electric_lab::ReportOf(design, rho_kgpm3)};
  best.after = best.before;
  double highest = ScoreOf(best.before, goal);
  const auto consider = [&](const ElectricDesign& drawn) {
    ElectricDesign variant;
    try {
      variant = family.Checked(drawn);
    } catch (const std::invalid_argument&) {
      return;  // outside of the limits
    }
    DesignReport report = models::electric_lab::ReportOf(variant, rho_kgpm3);
    ++best.evaluations;
    if (const double score = ScoreOf(report, goal); score > highest) {
      highest = score;
      best.design = std::move(variant);
      best.changed = true;
      best.after = std::move(report);
    }
  };
  const bool wing = best.before.geometry.wing;
  const std::span<const double> spans = wing ? std::span<const double>(kSpans) : kAsItIs;
  const std::span<const double> areas = wing ? std::span<const double>(kWingAreas) : kAsItIs;
  for (const double propeller : kPropellers) {
    for (const double motor : kMotors) {
      for (const double span : spans) {
        for (const double area : areas) {
          ElectricDesign drawn = design;
          drawn.span_m = design.span_m * span;
          drawn.area_m2 = design.area_m2 * area;
          drawn.diameter_m = design.diameter_m * propeller;
          drawn.motor_kw = design.motor_kw * motor;
          consider(drawn);
        }
      }
    }
  }
  return best;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
