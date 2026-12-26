#include "aerodt/communication/python/processor_classes.hpp"

#include <algorithm>
#include <cstddef>
#include <map>
#include <tuple>
#include <utility>

#ifdef _WIN32
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#endif

namespace aerodt::communication::python {
namespace {

// The physical processors of every class, those of one class in the order of their numbers. Empty unless there are two classes.
[[nodiscard]] std::map<int, std::vector<ProcessorUnit>> Classes(std::span<const CpuSet> sets) {
  std::vector<CpuSet> sorted(sets.begin(), sets.end());
  std::stable_sort(sorted.begin(), sorted.end(), [](const CpuSet& a, const CpuSet& b) {
    return std::tie(a.group, a.physical, a.logical) < std::tie(b.group, b.physical, b.logical);
  });
  std::map<int, std::vector<ProcessorUnit>> classes;
  std::map<std::tuple<int, int, int>, std::size_t> places;
  for (const CpuSet& set : sorted) {
    auto& units = classes[set.efficiency];
    const auto [place, fresh] = places.try_emplace({set.efficiency, set.group, set.physical}, units.size());
    if (fresh) units.emplace_back();
    units[place->second].push_back(set.id);
  }
  if (classes.size() < 2) classes.clear();
  return classes;
}

}  // namespace

std::vector<CpuSet> CpuSets() {
#ifdef _WIN32
  ULONG need = 0;
  GetSystemCpuSetInformation(nullptr, 0, &need, nullptr, 0);
  if (!need) return {};
  std::vector<std::byte> data(need);
  if (!GetSystemCpuSetInformation(reinterpret_cast<PSYSTEM_CPU_SET_INFORMATION>(data.data()), need, &need, nullptr, 0)) return {};
  std::vector<CpuSet> sets;
  for (std::size_t at = 0; at + offsetof(SYSTEM_CPU_SET_INFORMATION, CpuSet) <= need;) {
    const auto& entry = *reinterpret_cast<const SYSTEM_CPU_SET_INFORMATION*>(data.data() + at);
    if (entry.Size < sizeof(SYSTEM_CPU_SET_INFORMATION) || at + entry.Size > need) return {};
    if (entry.Type == CpuSetInformation) {
      sets.push_back({.id = entry.CpuSet.Id, .group = entry.CpuSet.Group, .logical = entry.CpuSet.LogicalProcessorIndex,
                      .physical = entry.CpuSet.CoreIndex, .efficiency = entry.CpuSet.EfficiencyClass});
    }
    at += entry.Size;
  }
  return sets;
#else
  return {};
#endif
}

std::vector<ProcessorUnit> PerformanceSets(std::span<const CpuSet> sets) {
  const auto classes = Classes(sets);
  return classes.empty() ? std::vector<ProcessorUnit>() : classes.rbegin()->second;
}

std::vector<ProcessorUnit> EfficiencySets(std::span<const CpuSet> sets) {
  auto classes = Classes(sets);
  if (classes.empty()) return {};
  classes.erase(std::prev(classes.end()));
  std::vector<ProcessorUnit> slower;
  for (auto& [efficiency, units] : classes) slower.insert(slower.end(), units.begin(), units.end());
  return slower;
}

ScenarioWorkers ScenarioWorkerCounts(int logical, int requested_workers, int performance_units) {
  logical = std::max(1, logical);
  const int automatic = std::min(24, std::max(1, logical - std::max(2, logical / 4)));
  const int workers = std::min(logical, requested_workers ? requested_workers : automatic);
  // One performance core stays with the thread that runs the day, and at least two thirds of the threads with the other aircraft.
  return {.workers = workers, .fast_workers = std::max(0, std::min(workers / 3, performance_units - 1))};
}

bool PinCurrentThread([[maybe_unused]] std::span<const std::uint32_t> ids) {
#ifdef _WIN32
  if (ids.empty()) return false;
  const std::vector<ULONG> selected(ids.begin(), ids.end());
  return SetThreadSelectedCpuSets(GetCurrentThread(), selected.data(), static_cast<ULONG>(selected.size())) != 0;
#else
  return false;
#endif
}

void FreeCurrentThread() {
#ifdef _WIN32
  SetThreadSelectedCpuSets(GetCurrentThread(), nullptr, 0);
#endif
}

}  // namespace aerodt::communication::python
