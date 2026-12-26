#pragma once

// A map that is walked in the order its keys were first inserted.
//
// The reference implementation keeps its bookkeeping in dictionaries and its decisions
// depend on their order (the first of equal candidates wins). The rules are those of a
// Python dict: assigning to a key that is present keeps its place, erasing frees the
// place, and a key inserted again after that goes to the end.

#include <cstddef>
#include <functional>
#include <iterator>
#include <optional>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <unordered_map>
#include <utility>
#include <vector>

namespace aerodt::foundation::records {

// `At` found nothing. Python sees it as a KeyError.
class MissingKey : public std::out_of_range {
 public:
  using std::out_of_range::out_of_range;
};

// A pointer or reference to a value (Find, At, Set) is good until the next new key: the places move. While the map is walked,
// values may change and the entry the walk stands on may be erased; to add keys, walk over Keys().
template <typename Key, typename Value, typename Hash = std::hash<Key>, typename Equal = std::equal_to<Key>>
class OrderedMap {
 public:
  using Entry = std::pair<const Key, Value>;

 private:
  using Slot = std::optional<Entry>;

  template <bool kConst>
  class Walker {
   public:
    using iterator_category = std::forward_iterator_tag;
    using value_type = Entry;
    using difference_type = std::ptrdiff_t;
    using Slots = std::conditional_t<kConst, const std::vector<Slot>, std::vector<Slot>>;
    using reference = std::conditional_t<kConst, const Entry&, Entry&>;
    using pointer = std::conditional_t<kConst, const Entry*, Entry*>;

    Walker() = default;
    Walker(Slots* slots, std::size_t at) : slots_(slots), at_(at) { Skip(); }
    operator Walker<true>() const { return Walker<true>(slots_, at_); }
    reference operator*() const { return *(*slots_)[at_]; }
    pointer operator->() const { return &*(*slots_)[at_]; }
    Walker& operator++() {
      ++at_;
      Skip();
      return *this;
    }
    Walker operator++(int) {
      Walker before = *this;
      ++*this;
      return before;
    }
    // Erasing the last entry empties the storage, so the end moves under a walk that goes on.
    friend bool operator==(const Walker& a, const Walker& b) { return a.at_ == b.at_ || (a.Done() && b.Done()); }

   private:
    friend class OrderedMap;
    [[nodiscard]] bool Done() const { return !slots_ || at_ >= slots_->size(); }
    void Skip() {
      while (at_ < slots_->size() && !(*slots_)[at_]) ++at_;
    }
    Slots* slots_{nullptr};
    std::size_t at_{0};
  };

 public:
  using iterator = Walker<false>;
  using const_iterator = Walker<true>;

  OrderedMap() = default;
  OrderedMap(std::initializer_list<std::pair<Key, Value>> entries) {
    for (const auto& [key, value] : entries) Set(key, value);
  }
  OrderedMap(const OrderedMap& other) { CopyFrom(other); }
  OrderedMap(OrderedMap&&) noexcept = default;
  OrderedMap& operator=(const OrderedMap& other) {
    if (this != &other) {
      Clear();
      CopyFrom(other);
    }
    return *this;
  }
  OrderedMap& operator=(OrderedMap&&) noexcept = default;

  [[nodiscard]] std::size_t Size() const { return index_.size(); }
  [[nodiscard]] bool Empty() const { return index_.empty(); }
  [[nodiscard]] std::size_t size() const { return index_.size(); }
  [[nodiscard]] bool empty() const { return index_.empty(); }
  void Reserve(std::size_t count) {
    slots_.reserve(count);
    index_.reserve(count);
  }
  void Clear() {
    slots_.clear();
    index_.clear();
  }

  [[nodiscard]] bool Contains(const Key& key) const { return index_.find(key) != index_.end(); }
  [[nodiscard]] Value* Find(const Key& key) {
    const auto found = index_.find(key);
    return found == index_.end() ? nullptr : &slots_[found->second]->second;
  }
  [[nodiscard]] const Value* Find(const Key& key) const {
    const auto found = index_.find(key);
    return found == index_.end() ? nullptr : &slots_[found->second]->second;
  }
  [[nodiscard]] Value& At(const Key& key) {
    if (Value* value = Find(key)) return *value;
    throw MissingKey(TextOf(key));
  }
  [[nodiscard]] const Value& At(const Key& key) const {
    if (const Value* value = Find(key)) return *value;
    throw MissingKey(TextOf(key));
  }
  // Like dict[key] = value: an existing key keeps its place.
  Value& Set(const Key& key, Value value) {
    if (Value* existing = Find(key)) {
      *existing = std::move(value);
      return *existing;
    }
    return Append(key, std::move(value));
  }
  // Like dict.setdefault(key, value).
  Value& SetDefault(const Key& key, Value value = Value{}) {
    if (Value* existing = Find(key)) return *existing;
    return Append(key, std::move(value));
  }
  // Creates the value on first use, as a defaultdict does.
  Value& operator[](const Key& key) { return SetDefault(key); }
  bool Erase(const Key& key) {
    const auto found = index_.find(key);
    if (found == index_.end()) return false;
    slots_[found->second].reset();
    index_.erase(found);
    ++holes_;
    if (index_.empty()) {
      slots_.clear();
      holes_ = 0;
    }
    return true;
  }
  // Like dict.pop(key, None).
  std::optional<Value> Pop(const Key& key) {
    const auto found = index_.find(key);
    if (found == index_.end()) return std::nullopt;
    std::optional<Value> value(std::move(slots_[found->second]->second));
    Erase(key);
    return value;
  }
  // Closes the gaps that erasing leaves. Never call it while walking the map; it runs
  // by itself when a new key is added and most places are free.
  void Compact() {
    if (holes_ == 0) return;
    std::vector<Slot> kept;
    kept.reserve(index_.size());
    for (Slot& slot : slots_) {
      if (!slot) continue;
      index_[slot->first] = kept.size();
      kept.emplace_back(std::in_place, slot->first, std::move(slot->second));
    }
    slots_ = std::move(kept);
    holes_ = 0;
  }

  [[nodiscard]] iterator begin() { return iterator(&slots_, 0); }
  [[nodiscard]] iterator end() { return iterator(&slots_, slots_.size()); }
  [[nodiscard]] const_iterator begin() const { return const_iterator(&slots_, 0); }
  [[nodiscard]] const_iterator end() const { return const_iterator(&slots_, slots_.size()); }

  // The keys as they stand now, for walking while the map changes (list(dict)).
  [[nodiscard]] std::vector<Key> Keys() const {
    std::vector<Key> keys;
    keys.reserve(Size());
    for (const auto& entry : *this) keys.push_back(entry.first);
    return keys;
  }
  // Equal contents; the order does not matter, as with dictionaries.
  friend bool operator==(const OrderedMap& a, const OrderedMap& b) {
    if (a.Size() != b.Size()) return false;
    for (const auto& [key, value] : a) {
      const Value* other = b.Find(key);
      if (!other || !(*other == value)) return false;
    }
    return true;
  }

 private:
  [[nodiscard]] static std::string TextOf(const Key& key) {
    if constexpr (std::is_convertible_v<Key, std::string>) {
      return std::string(key);
    } else if constexpr (std::is_arithmetic_v<Key>) {
      return std::to_string(key);
    } else {
      return "key is not in the map";
    }
  }
  Value& Append(const Key& key, Value value) {
    if (holes_ > 16 && holes_ * 2 > slots_.size()) Compact();
    slots_.emplace_back(std::in_place, key, std::move(value));
    index_.emplace(key, slots_.size() - 1);
    return slots_.back()->second;
  }
  void CopyFrom(const OrderedMap& other) {
    Reserve(other.Size());
    for (const auto& [key, value] : other) Append(key, value);
  }

  std::vector<Slot> slots_;
  std::unordered_map<Key, std::size_t, Hash, Equal> index_;
  std::size_t holes_{0};
};

}  // namespace aerodt::foundation::records
