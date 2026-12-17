// ---- template matching for dynamic strings (mirrors src/template-match.js) ----
// "Score: %d" -> "Diem: %d" also translates "Score: 120". Placeholders:
// printf (%d %i %u %x %f %s %c, %1$s positional, %% literal) and {0} / {name}.
struct TplSlot { int kind; bool brace; std::string id; int pid; };   // kind: 0 any, 1 int, 2 hex, 3 float, 4 char
struct TplSeg { bool slot; std::string lit; TplSlot s; };
struct Tpl { std::vector<TplSeg> segs; std::string prefix, key, value; };
static std::vector<Tpl> g_tpls;

static bool tplIs(const char* set, char c) { return c != 0 && std::strchr(set, c) != nullptr; }
static bool tplDigit(char c) { return c >= '0' && c <= '9'; }
static bool tplAlpha(char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'; }

// Length of the placeholder token at s[i] (0 = none). pct = "%%".
static size_t tplToken(const std::string& s, size_t i, TplSlot& out, bool& pct) {
  pct = false;
  const size_t n = s.size();
  if (s[i] == '%') {
    if (i + 1 < n && s[i + 1] == '%') { pct = true; return 2; }
    size_t j = i + 1, k = j; int pos = 0;
    while (k < n && tplDigit(s[k])) k++;
    if (k > j && k < n && s[k] == '$') { pos = std::atoi(s.substr(j, k - j).c_str()); j = k + 1; }
    while (j < n && tplIs("-+0#", s[j])) j++;
    while (j < n && tplDigit(s[j])) j++;
    if (j < n && s[j] == '.') { size_t d = j + 1; while (d < n && tplDigit(s[d])) d++; if (d == j + 1) return 0; j = d; }
    if (j + 1 < n && ((s[j] == 'h' && s[j + 1] == 'h') || (s[j] == 'l' && s[j + 1] == 'l')) && j + 2 < n && tplIs("diuoxXeEfFgGcsp", s[j + 2])) j += 2;
    else if (j + 1 < n && tplIs("hlLzjt", s[j]) && tplIs("diuoxXeEfFgGcsp", s[j + 1])) j += 1;
    if (j >= n || !tplIs("diuoxXeEfFgGcsp", s[j])) return 0;
    const char c = s[j];
    out.brace = false; out.pid = pos; out.id.clear();
    out.kind = tplIs("diu", c) ? 1 : tplIs("xX", c) ? 2 : tplIs("eEfFgG", c) ? 3 : (c == 'c' ? 4 : 0);
    return j + 1 - i;
  }
  if (s[i] == '{') {
    size_t j = i + 1;
    if (j < n && tplDigit(s[j])) { while (j < n && tplDigit(s[j])) j++; }
    else if (j < n && tplAlpha(s[j])) { while (j < n && (tplAlpha(s[j]) || tplDigit(s[j]))) j++; }
    else return 0;
    out.id = s.substr(i + 1, j - i - 1);
    if (j < n && s[j] == ':') { size_t c = s.find('}', j); if (c == std::string::npos) return 0; j = c; }
    if (j >= n || s[j] != '}') return 0;
    out.brace = true; out.kind = 0; out.pid = 0;
    return j + 1 - i;
  }
  return 0;
}

// Compile `key` into a template; false if it has no placeholder.
static bool tplAdd(const std::string& key, const std::string& value) {
  Tpl t; std::string lit; int seq = 0; bool any = false; size_t i = 0;
  while (i < key.size()) {
    TplSlot sl; bool pct; size_t len = tplToken(key, i, sl, pct);
    if (!len) { lit += key[i++]; continue; }
    if (pct) { lit += '%'; i += len; continue; }
    if (!any) { t.prefix = lit; any = true; }
    if (!sl.brace && sl.pid == 0) sl.pid = ++seq;
    if (!lit.empty()) { TplSeg g; g.slot = false; g.lit = lit; t.segs.push_back(g); lit.clear(); }
    TplSeg g; g.slot = true; g.s = sl; t.segs.push_back(g);
    i += len;
  }
  if (!any) return false;
  if (!lit.empty()) { TplSeg g; g.slot = false; g.lit = lit; t.segs.push_back(g); }
  t.key = key; t.value = value;
  g_tpls.push_back(t);
  return true;
}

// More specific templates (longer literal prefix, then longer key) first.
static void tplFinalize() {
  std::stable_sort(g_tpls.begin(), g_tpls.end(), [](const Tpl& a, const Tpl& b) {
    if (a.prefix.size() != b.prefix.size()) return a.prefix.size() > b.prefix.size();
    return a.key.size() > b.key.size();
  });
}

static bool tplIsFloat(const std::string& s, size_t a, size_t b) {
  size_t i = a;
  if (i < b && (s[i] == '+' || s[i] == '-')) i++;
  size_t d1 = 0; while (i < b && tplDigit(s[i])) { i++; d1++; }
  bool dot = false; size_t d2 = 0;
  if (i < b && s[i] == '.') { dot = true; i++; while (i < b && tplDigit(s[i])) { i++; d2++; } }
  if (dot ? d2 == 0 : d1 == 0) return false;
  if (i < b && (s[i] == 'e' || s[i] == 'E')) {
    i++; if (i < b && (s[i] == '+' || s[i] == '-')) i++;
    size_t d3 = 0; while (i < b && tplDigit(s[i])) { i++; d3++; }
    if (!d3) return false;
  }
  return i == b;
}

static bool tplMatchAt(const Tpl& t, size_t si, const std::string& s, size_t pos, std::vector<std::string>& caps) {
  if (si == t.segs.size()) return pos == s.size();
  const TplSeg& g = t.segs[si];
  if (!g.slot) {
    if (s.size() - pos < g.lit.size() || s.compare(pos, g.lit.size(), g.lit) != 0) return false;
    return tplMatchAt(t, si + 1, s, pos + g.lit.size(), caps);
  }
  std::vector<size_t> ends;   // candidate end positions, in regex preference order
  const size_t n = s.size();
  if (g.s.kind == 1) {                       // [-+]?[0-9]+  (greedy)
    size_t k = pos; if (k < n && (s[k] == '+' || s[k] == '-')) k++;
    size_t d = k; while (d < n && tplDigit(s[d])) d++;
    for (size_t e = d; e > k; e--) ends.push_back(e);
  } else if (g.s.kind == 2) {                // [0-9A-Fa-f]+ (greedy)
    size_t d = pos; while (d < n && (tplDigit(s[d]) || tplIs("abcdefABCDEF", s[d]))) d++;
    for (size_t e = d; e > pos; e--) ends.push_back(e);
  } else if (g.s.kind == 3) {                // float (greedy)
    size_t d = pos; while (d < n && (tplDigit(s[d]) || tplIs(".eE+-", s[d]))) d++;
    for (size_t e = d; e > pos; e--) if (tplIsFloat(s, pos, e)) ends.push_back(e);
  } else if (g.s.kind == 4) {                // one character (UTF-8 code point)
    if (pos < n) { size_t e = pos + 1; while (e < n && (static_cast<unsigned char>(s[e]) & 0xC0) == 0x80) e++; ends.push_back(e); }
  } else {                                   // [\s\S]+? (lazy), only on UTF-8 boundaries
    for (size_t e = pos + 1; e <= n; e++) if (e == n || (static_cast<unsigned char>(s[e]) & 0xC0) != 0x80) ends.push_back(e);
  }
  for (size_t k = 0; k < ends.size(); k++) {
    caps.push_back(s.substr(pos, ends[k] - pos));
    if (tplMatchAt(t, si + 1, s, ends[k], caps)) return true;
    caps.pop_back();
  }
  return false;
}

static bool tplFill(const Tpl& t, const std::vector<std::string>& caps, std::string& out) {
  std::map<std::string, std::string> byBrace; std::map<int, std::string> byPf;
  size_t ci = 0;
  for (size_t i = 0; i < t.segs.size(); i++) {
    const TplSeg& g = t.segs[i];
    if (!g.slot) continue;
    if (g.s.brace) { if (!byBrace.count(g.s.id)) byBrace[g.s.id] = caps[ci]; }
    else byPf[g.s.pid] = caps[ci];
    ci++;
  }
  const std::string& v = t.value; int seq = 0; size_t i = 0;
  out.clear();
  while (i < v.size()) {
    TplSlot sl; bool pct; size_t len = tplToken(v, i, sl, pct);
    if (!len) { out += v[i++]; continue; }
    if (pct) { out += '%'; i += len; continue; }
    if (sl.brace) { std::map<std::string, std::string>::iterator it = byBrace.find(sl.id); if (it == byBrace.end()) return false; out += it->second; }
    else { int id = sl.pid ? sl.pid : ++seq; std::map<int, std::string>::iterator it = byPf.find(id); if (it == byPf.end()) return false; out += it->second; }
    i += len;
  }
  return true;
}

// Translate `s` with the first matching template.
static bool tplTranslate(const std::string& s, std::string& out) {
  if (s.size() > 4096) return false;
  std::vector<std::string> caps;
  for (size_t i = 0; i < g_tpls.size(); i++) {
    const Tpl& t = g_tpls[i];
    if (!t.prefix.empty() && s.compare(0, t.prefix.size(), t.prefix) != 0) continue;
    caps.clear();
    if (tplMatchAt(t, 0, s, 0, caps) && tplFill(t, caps, out)) return true;
  }
  return false;
}
