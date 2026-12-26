#pragma once

// Which logical processors are fast and which are efficient, and pinning a thread to them.
//
// Windows reports an efficiency class for every CPU set; on a hybrid CPU the performance cores carry the higher class. A
// caller that wants a busy thread on a performance core reads the sets here and pins its own thread to them.
// Nothing here throws. On another system, on a CPU with a single class, or when Windows refuses, the answer is nothing or
// false and the thread stays wherever the scheduler puts it.

#include <cstdint>
#include <optional>
#include <span>
#include <vector>

namespace aerodt::communication::python {

// One logical processor as Windows describes it.
struct CpuSet {
  std::uint32_t id{};  // what a thread is pinned with
  int group{};
  int logical{};
  int physical{};    // the core it belongs to, within its group
  int efficiency{};  // its class: the higher, the faster
};

using ProcessorUnit = std::vector<std::uint32_t>;  // the CPU set ids of one physical processor

// Every CPU set of this computer, or nothing.
[[nodiscard]] std::vector<CpuSet> CpuSets();

// The physical processors of the most performant class; nothing unless the CPU is hybrid.
[[nodiscard]] std::vector<ProcessorUnit> PerformanceSets(std::span<const CpuSet> sets);
// Those of every less performant class, the slowest first.
[[nodiscard]] std::vector<ProcessorUnit> EfficiencySets(std::span<const CpuSet> sets);

struct ScenarioWorkers {
  int workers{};       // threads that fly aircraft
  int fast_workers{};  // how many of them are kept for the heavy ones
};

// How many threads fly a day on a computer with `logical` processors, `performance_units` of them on fast cores of their own.
// Zero requested workers: as many as the computer can give.
[[nodiscard]] ScenarioWorkers ScenarioWorkerCounts(int logical, int requested_workers, int performance_units);

// Limits the calling thread to these CPU sets. False when that is not possible, and without any.
bool PinCurrentThread(std::span<const std::uint32_t> ids);
// Lets the calling thread run on every processor again.
void FreeCurrentThread();

}  // namespace aerodt::communication::python
