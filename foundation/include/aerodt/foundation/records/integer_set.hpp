#pragma once

// A set of whole numbers that is walked in the order a Python set of ints is walked.
//
// The reference implementation gathers places in a set and takes the first of equal candidates
// it meets on its walk through that set. The order of the walk is fixed, but it is neither the
// order of the numbers nor the order they came in: it is the order of the slots of CPython's
// hash table, which follows from the numbers (an int is its own hash), from the order they were
// added in and from how the table grew. This class keeps the same table (Objects/setobject.c of
// CPython 3.12) for the operations needed here: adding numbers one by one, which is also what
// `set.update(list)` does, and walking. Copying one Python set into another lays the table out
// differently and is not imitated.

#include <cstddef>
#include <cstdint>
#include <iterator>
#include <vector>

namespace aerodt::foundation::records {

class IntegerSet {
 private:
  struct Slot {
    std::int64_t value{};
    bool taken{false};
  };

 public:
  class Walker {
   public:
    using iterator_category = std::forward_iterator_tag;
    using value_type = std::int64_t;
    using difference_type = std::ptrdiff_t;
    using pointer = const std::int64_t*;
    using reference = const std::int64_t&;

    Walker() = default;
    Walker(const Slot* at, const Slot* end) : at_(at), end_(end) { SkipFree(); }
    reference operator*() const { return at_->value; }
    pointer operator->() const { return &at_->value; }
    Walker& operator++() {
      ++at_;
      SkipFree();
      return *this;
    }
    Walker operator++(int) {
      Walker before = *this;
      ++*this;
      return before;
    }
    friend bool operator==(const Walker& a, const Walker& b) { return a.at_ == b.at_; }

   private:
    void SkipFree() {
      while (at_ != end_ && !at_->taken) ++at_;
    }
    const Slot* at_{nullptr};
    const Slot* end_{nullptr};
  };

  IntegerSet() : slots_(kSmallest) {}

  // False when the number was there already.
  bool Insert(std::int64_t value) {
    if (!Place(slots_, value)) return false;
    ++size_;
    // The table grows when three fifths of it are taken, to more than four times the numbers in it.
    if (size_ * 5 >= (slots_.size() - 1) * 3) Grow(size_ > 50000 ? size_ * 2 : size_ * 4);
    return true;
  }

  [[nodiscard]] std::size_t Size() const { return size_; }
  [[nodiscard]] bool Empty() const { return size_ == 0; }
  [[nodiscard]] Walker begin() const { return {slots_.data(), slots_.data() + slots_.size()}; }
  [[nodiscard]] Walker end() const { return {slots_.data() + slots_.size(), slots_.data() + slots_.size()}; }

 private:
  static constexpr std::size_t kSmallest = 8;
  static constexpr std::size_t kNeighbours = 9;  // slots looked at beside the first before jumping on
  static constexpr int kPerturbShift = 5;

  // hash(int): the remainder by 2^61 - 1 with the sign of the number; -1 is kept for errors.
  [[nodiscard]] static std::uint64_t HashOf(std::int64_t value) {
    constexpr std::uint64_t kModulus = (std::uint64_t{1} << 61) - 1;
    const bool negative = value < 0;
    const std::uint64_t magnitude = negative ? std::uint64_t{0} - static_cast<std::uint64_t>(value) : static_cast<std::uint64_t>(value);
    const std::uint64_t rest = magnitude % kModulus;
    if (!negative) return rest;
    return rest == 1 ? std::uint64_t{0} - 2 : std::uint64_t{0} - rest;
  }

  static bool Place(std::vector<Slot>& slots, std::int64_t value) {
    const std::uint64_t mask = slots.size() - 1;
    std::uint64_t perturb = HashOf(value);
    std::uint64_t first = perturb & mask;
    for (;;) {
      const std::uint64_t last = first + kNeighbours <= mask ? first + kNeighbours : first;
      for (std::uint64_t at = first; at <= last; ++at) {
        Slot& slot = slots[static_cast<std::size_t>(at)];
        if (!slot.taken) {
          slot = {value, true};
          return true;
        }
        if (slot.value == value) return false;
      }
      perturb >>= kPerturbShift;
      first = (first * 5 + 1 + perturb) & mask;
    }
  }

  void Grow(std::size_t more_than) {
    std::size_t size = kSmallest;
    while (size <= more_than) size *= 2;
    std::vector<Slot> larger(size);
    for (const Slot& slot : slots_) {
      if (slot.taken) Place(larger, slot.value);
    }
    slots_.swap(larger);
  }

  std::vector<Slot> slots_;
  std::size_t size_{0};
};

}  // namespace aerodt::foundation::records
