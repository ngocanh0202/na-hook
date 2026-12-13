#include <iostream>
#include "ui_translation_lookup.inc"

int main() {
  using Table = std::unordered_map<std::string, std::string>;
  const std::string nbsp = "\xC2\xA0", narrow = "\xE2\x80\xAF";
  const Table table = {
    {"East District's Enigma", "Bi An Khu Dong"},
    {"First line\nSecond line", "Dong dau\nDong hai"},
    {"Exact key", "first"},
    {"Exact" + nbsp + "key", "second"},
    {"<b>Keep markup</b>", "<b>Giu dinh dang</b>"},
    {"<nobr>Explicit</nobr>", "<nobr>Specific</nobr>"},
    {"Explicit", "Normal"},
  };
  UiTranslationLookup matcher;
  matcher.initialize(table);
  auto check = [&](const std::string& input, const char* expected) {
    std::string buffer;
    auto result = matcher.find(table, input, buffer);
    if ((!expected && !result) || (expected && result && *result == expected)) return true;
    std::cerr << "Unexpected translation for: " << input << '\n';
    return false;
  };
  return !(check("<nobr>East" + nbsp + "District's" + narrow + "Enigma</nobr>", "<nobr>Bi An Khu Dong</nobr>") &&
           check("First line\r\nSecond line", "Dong dau\nDong hai") &&
           check("Exact key", "first") &&
           check("Exact" + nbsp + "key", "second") &&
           check("Exact" + narrow + "key", nullptr) &&
           check("<nobr>Explicit</nobr>", "<nobr>Specific</nobr>") &&
           check("Keep markup", nullptr) &&
           check("<i>Keep markup</i>", nullptr) &&
           check("UpdateUtils", nullptr) &&
           check("First line Second line", nullptr));
}
