// Exact display translations with conservative handling of UTF-8 whitespace.
// Included by the Windows runtime and the standalone C++ regression fixture.
#include <string>
#include <unordered_map>

static std::string uiLookupKey(const std::string& text) {
  std::string result;
  result.reserve(text.size());
  for (size_t i = 0; i < text.size(); i++) {
    if (text.compare(i, 2, "\xC2\xA0") == 0) {
      result.push_back(' ');
      i++;
    } else if (text.compare(i, 3, "\xE2\x80\xAF") == 0) {
      result.push_back(' ');
      i += 2;
    } else if (text.compare(i, 2, "\r\n") == 0) {
      result.push_back('\n');
      i++;
    } else {
      result.push_back(text[i]);
    }
  }
  return result;
}

class UiTranslationLookup {
  using Table = std::unordered_map<std::string, std::string>;
  std::unordered_map<std::string, const std::string*> normalized;

  const std::string* exactOrNormalized(const Table& table, const std::string& key) const {
    auto exact = table.find(key);
    if (exact != table.end()) return &exact->second;
    auto fallback = normalized.find(uiLookupKey(key));
    return fallback != normalized.end() ? fallback->second : nullptr;
  }

public:
  // The table and its string values remain alive and unchanged during gameplay.
  void initialize(const Table& table) {
    normalized.clear();
    normalized.reserve(table.size());
    for (const auto& row : table) {
      auto entry = normalized.emplace(uiLookupKey(row.first), &row.second);
      auto& expected = entry.first->second;
      if (!entry.second && expected && *expected != row.second) expected = nullptr;
    }
  }

  const std::string* find(const Table& table, const std::string& source, std::string& wrapped) const {
    if (auto match = exactOrNormalized(table, source)) return match;
    static const std::string open = "<nobr>", close = "</nobr>";
    if (source.size() <= open.size() + close.size() ||
        source.compare(0, open.size(), open) != 0 ||
        source.compare(source.size() - close.size(), close.size(), close) != 0) return nullptr;
    const auto inner = source.substr(open.size(), source.size() - open.size() - close.size());
    if (auto match = exactOrNormalized(table, inner)) {
      wrapped = open + *match + close;
      return &wrapped;
    }
    return nullptr;
  }
};
