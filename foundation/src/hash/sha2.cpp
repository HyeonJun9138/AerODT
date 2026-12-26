#include "aerodt/foundation/hash/sha2.hpp"

#include <algorithm>
#include <bit>
#include <span>

namespace aerodt::foundation::hash {
namespace {

constexpr std::array<std::uint32_t, 64> kRound256{
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};

constexpr std::array<std::uint64_t, 80> kRound512{
    0x428a2f98d728ae22, 0x7137449123ef65cd, 0xb5c0fbcfec4d3b2f, 0xe9b5dba58189dbbc, 0x3956c25bf348b538,
    0x59f111f1b605d019, 0x923f82a4af194f9b, 0xab1c5ed5da6d8118, 0xd807aa98a3030242, 0x12835b0145706fbe,
    0x243185be4ee4b28c, 0x550c7dc3d5ffb4e2, 0x72be5d74f27b896f, 0x80deb1fe3b1696b1, 0x9bdc06a725c71235,
    0xc19bf174cf692694, 0xe49b69c19ef14ad2, 0xefbe4786384f25e3, 0x0fc19dc68b8cd5b5, 0x240ca1cc77ac9c65,
    0x2de92c6f592b0275, 0x4a7484aa6ea6e483, 0x5cb0a9dcbd41fbd4, 0x76f988da831153b5, 0x983e5152ee66dfab,
    0xa831c66d2db43210, 0xb00327c898fb213f, 0xbf597fc7beef0ee4, 0xc6e00bf33da88fc2, 0xd5a79147930aa725,
    0x06ca6351e003826f, 0x142929670a0e6e70, 0x27b70a8546d22ffc, 0x2e1b21385c26c926, 0x4d2c6dfc5ac42aed,
    0x53380d139d95b3df, 0x650a73548baf63de, 0x766a0abb3c77b2a8, 0x81c2c92e47edaee6, 0x92722c851482353b,
    0xa2bfe8a14cf10364, 0xa81a664bbc423001, 0xc24b8b70d0f89791, 0xc76c51a30654be30, 0xd192e819d6ef5218,
    0xd69906245565a910, 0xf40e35855771202a, 0x106aa07032bbd1b8, 0x19a4c116b8d2d0c8, 0x1e376c085141ab53,
    0x2748774cdf8eeb99, 0x34b0bcb5e19b48a8, 0x391c0cb3c5c95a63, 0x4ed8aa4ae3418acb, 0x5b9cca4f7763e373,
    0x682e6ff3d6b2b8a3, 0x748f82ee5defb2fc, 0x78a5636f43172f60, 0x84c87814a1f0ab72, 0x8cc702081a6439ec,
    0x90befffa23631e28, 0xa4506cebde82bde9, 0xbef9a3f7b2c67915, 0xc67178f2e372532b, 0xca273eceea26619c,
    0xd186b8c721c0c207, 0xeada7dd6cde0eb1e, 0xf57d4f7fee6ed178, 0x06f067aa72176fba, 0x0a637dc5a2c898a6,
    0x113f9804bef90dae, 0x1b710b35131c471b, 0x28db77f523047d84, 0x32caab7b40c72493, 0x3c9ebe0a15c9bebc,
    0x431d67c49c100d4c, 0x4cc5d4becb3e42b6, 0x597f299cfc657e2a, 0x5fcb6fab3ad6faec, 0x6c44198c4a475817};

// By how much the words of a block and of the state are turned or shifted.
struct Turns {
  int early_a, early_b, early_shift;  // of the word fifteen before
  int late_a, late_b, late_shift;     // of the word two before
  int first_a, first_b, first_c;      // of the fifth word of the state
  int second_a, second_b, second_c;   // of the first
};
constexpr Turns kTurns256{7, 18, 3, 17, 19, 10, 6, 11, 25, 2, 13, 22};
constexpr Turns kTurns512{1, 8, 7, 19, 61, 6, 14, 18, 41, 28, 34, 39};

template <typename Word>
[[nodiscard]] Word ReadWord(const char* bytes) {
  Word word = 0;
  for (std::size_t i = 0; i < sizeof(Word); ++i) word = static_cast<Word>(word << 8 | static_cast<unsigned char>(bytes[i]));
  return word;
}

template <typename Word>
void WriteWord(Word word, std::uint8_t* bytes) {
  for (std::size_t i = 0; i < sizeof(Word); ++i) bytes[i] = static_cast<std::uint8_t>(word >> (8 * (sizeof(Word) - 1 - i)));
}

// Takes one block of sixteen words into the state.
template <typename Word, std::size_t kRounds, const std::array<Word, kRounds>& kConstants, const Turns& kTurn>
void Compress(std::array<Word, 8>& state, const char* block) {
  std::array<Word, 16> w;
  for (std::size_t i = 0; i < 16; ++i) w[i] = ReadWord<Word>(block + i * sizeof(Word));
  auto [a, b, c, d, e, f, g, h] = state;
  for (std::size_t i = 0; i < kRounds; ++i) {
    if (i >= 16) {
      const Word early = w[(i - 15) % 16];
      const Word late = w[(i - 2) % 16];
      w[i % 16] += (std::rotr(early, kTurn.early_a) ^ std::rotr(early, kTurn.early_b) ^ (early >> kTurn.early_shift)) +
                   w[(i - 7) % 16] +
                   (std::rotr(late, kTurn.late_a) ^ std::rotr(late, kTurn.late_b) ^ (late >> kTurn.late_shift));
    }
    const Word first = h + (std::rotr(e, kTurn.first_a) ^ std::rotr(e, kTurn.first_b) ^ std::rotr(e, kTurn.first_c)) +
                       (g ^ (e & (f ^ g))) + kConstants[i] + w[i % 16];
    const Word second = (std::rotr(a, kTurn.second_a) ^ std::rotr(a, kTurn.second_b) ^ std::rotr(a, kTurn.second_c)) +
                        ((a & b) | (c & (a | b)));
    h = g;
    g = f;
    f = e;
    e = d + first;
    d = c;
    c = b;
    b = a;
    a = first + second;
  }
  const std::array<Word, 8> change{a, b, c, d, e, f, g, h};
  for (std::size_t i = 0; i < 8; ++i) state[i] += change[i];
}

constexpr auto kCompress256 = &Compress<std::uint32_t, 64, kRound256, kTurns256>;
constexpr auto kCompress512 = &Compress<std::uint64_t, 80, kRound512, kTurns512>;

// The last bytes, a single one bit, zeros, and the length of it all in bits; then the state as bytes.
template <typename Word>
[[nodiscard]] std::array<std::uint8_t, sizeof(Word) * 8> Finish(void (*compress)(std::array<Word, 8>&, const char*),
                                                                std::array<Word, 8> state, std::string_view rest,
                                                                std::uint64_t size) {
  constexpr std::size_t kBlock = sizeof(Word) * 16;
  std::array<char, kBlock * 2> last{};
  std::copy(rest.begin(), rest.end(), last.begin());
  last[rest.size()] = static_cast<char>(0x80);
  const std::size_t used = rest.size() + 1 + sizeof(Word) * 2 <= kBlock ? kBlock : kBlock * 2;
  for (std::size_t i = 0; i < 8; ++i) last[used - 1 - i] = static_cast<char>(size * 8 >> (8 * i));
  for (std::size_t at = 0; at < used; at += kBlock) compress(state, last.data() + at);
  std::array<std::uint8_t, sizeof(Word) * 8> digest{};
  for (std::size_t i = 0; i < 8; ++i) WriteWord(state[i], digest.data() + i * sizeof(Word));
  return digest;
}

[[nodiscard]] std::string HexText(std::span<const std::uint8_t> bytes) {
  constexpr std::string_view kDigits = "0123456789abcdef";
  std::string text;
  text.reserve(bytes.size() * 2);
  for (const std::uint8_t byte : bytes) {
    text += kDigits[byte >> 4];
    text += kDigits[byte & 15];
  }
  return text;
}

}  // namespace

void Sha256Stream::Add(std::string_view data) {
  size_ += data.size();
  if (rest_size_ > 0) {
    const std::size_t taken = std::min(data.size(), rest_.size() - rest_size_);
    std::copy_n(data.begin(), taken, rest_.begin() + static_cast<std::ptrdiff_t>(rest_size_));
    rest_size_ += taken;
    data.remove_prefix(taken);
    if (rest_size_ < rest_.size()) return;
    kCompress256(state_, rest_.data());
  }
  for (; data.size() >= rest_.size(); data.remove_prefix(rest_.size())) kCompress256(state_, data.data());
  std::copy(data.begin(), data.end(), rest_.begin());
  rest_size_ = data.size();
}

std::array<std::uint8_t, 32> Sha256Stream::Digest() const {
  return Finish(kCompress256, state_, std::string_view(rest_.data(), rest_size_), size_);
}

std::string Sha256Stream::HexDigest() const { return HexText(Digest()); }

std::array<std::uint8_t, 32> Sha256(std::string_view data) {
  Sha256Stream stream;
  stream.Add(data);
  return stream.Digest();
}

std::string Sha256Hex(std::string_view data) { return HexText(Sha256(data)); }

std::array<std::uint8_t, 64> Sha512(std::string_view data) {
  std::array<std::uint64_t, 8> state{0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
                                     0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179};
  const std::uint64_t size = data.size();
  for (; data.size() >= 128; data.remove_prefix(128)) kCompress512(state, data.data());
  return Finish(kCompress512, state, data, size);
}

}  // namespace aerodt::foundation::hash
