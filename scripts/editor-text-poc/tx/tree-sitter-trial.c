// Included after the instrumented runtime by tree-sitter-work.py --experiment.
// No production code links against this translation unit.
#include <time.h>

static double now(void) {
  struct timespec value;
  clock_gettime(CLOCK_MONOTONIC, &value);
  return value.tv_sec * 1000.0 + value.tv_nsec / 1e6;
}

static bool advance_cursor(TSTreeCursor *cursor) {
  if (ts_tree_cursor_goto_first_child(cursor)) return true;
  while (!ts_tree_cursor_goto_next_sibling(cursor)) {
    if (!ts_tree_cursor_goto_parent(cursor)) return false;
  }
  return true;
}

static bool same_point(TSPoint a, TSPoint b) {
  return a.row == b.row && a.column == b.column;
}

// Compare all public nodes, including punctuation, aliases and recovery.
static void verify(TSTree *actual, TSTree *cold) {
  TSTreeCursor left = ts_tree_cursor_new(ts_tree_root_node(actual));
  TSTreeCursor right = ts_tree_cursor_new(ts_tree_root_node(cold));
  for (;;) {
    TSNode a = ts_tree_cursor_current_node(&left), b = ts_tree_cursor_current_node(&right);
    assert(ts_node_symbol(a) == ts_node_symbol(b));
    assert(ts_node_grammar_symbol(a) == ts_node_grammar_symbol(b));
    assert(ts_node_child_count(a) == ts_node_child_count(b));
    assert(ts_node_is_extra(a) == ts_node_is_extra(b));
    assert(ts_node_is_missing(a) == ts_node_is_missing(b));
    assert(ts_node_start_byte(a) == ts_node_start_byte(b));
    assert(ts_node_end_byte(a) == ts_node_end_byte(b));
    assert(same_point(ts_node_start_point(a), ts_node_start_point(b)));
    assert(same_point(ts_node_end_point(a), ts_node_end_point(b)));
    assert(ts_tree_cursor_current_field_id(&left) == ts_tree_cursor_current_field_id(&right));
    bool more = advance_cursor(&left);
    assert(more == advance_cursor(&right));
    if (!more) break;
  }
  ts_tree_cursor_delete(&left);
  ts_tree_cursor_delete(&right);
}

static unsigned visits, shared;
static bool equal_span(Length a, Length b) {
  return a.bytes == b.bytes && same_point(a.extent, b.extent);
}

// Only for the same language, one full-document range and error-free trees.
// A false result always falls back to the original diff. Text edits remain dirty.
static bool same_shape(Subtree a, Subtree b, unsigned depth) {
  visits++;
  if (!a.data.is_inline && a.ptr == b.ptr) {
    shared++;
    return true;
  }
  if (depth > 128 || ts_subtree_symbol(a) != ts_subtree_symbol(b) ||
      ts_subtree_production_id(a) != ts_subtree_production_id(b) ||
      ts_subtree_extra(a) != ts_subtree_extra(b) ||
      ts_subtree_missing(a) != ts_subtree_missing(b) ||
      ts_subtree_visible(a) != ts_subtree_visible(b) ||
      ts_subtree_named(a) != ts_subtree_named(b) ||
      !equal_span(ts_subtree_padding(a), ts_subtree_padding(b)) ||
      !equal_span(ts_subtree_size(a), ts_subtree_size(b))) return false;
  unsigned n = ts_subtree_child_count(a);
  if (n != ts_subtree_child_count(b)) return false;
  for (unsigned i = 0; i < n; i++) {
    if (!same_shape(ts_subtree_children(a)[i], ts_subtree_children(b)[i], depth + 1)) return false;
  }
  return true;
}

static TSParser *make_parser(const TSLanguage *lang) {
  TSParser *parser = ts_parser_new();
  assert(ts_parser_set_language(parser, lang));
  return parser;
}

static void bench(unsigned n, unsigned block, bool ts) {
  const TSLanguage *lang = ts ? tree_sitter_typescript() : tree_sitter_javascript();
  unsigned len;
  char *s = fixture(n, block, false, &len);
  TSParser *parser = make_parser(lang);
  TSTree *old = ts_parser_parse_string(parser, NULL, s, len);
  assert(old && !ts_node_has_error(ts_tree_root_node(old)));
  unsigned row = block != 0, pos = 11 + 2*row;
  TSInputEdit edit = {pos, pos, pos+1, {row,11}, {row,11}, {row,12}};
  ts_tree_edit(old, &edit);
  memmove(s+pos+1, s+pos, len-pos);
  s[pos] = 'x';
  memset(&work, 0, sizeof work);
  double start = now();
  TSTree *next = ts_parser_parse_string(parser, old, s, len+1);
  double parse = now()-start;
  assert(next && !ts_node_has_error(ts_tree_root_node(next)));
  original = old->root.ptr;
  unsigned count = 0;
  start = now();
  TSRange *ranges = ts_tree_get_changed_ranges(old, next, &count);
  double diff = now()-start;
  visits = shared = 0;
  start = now();
  bool equal = same_shape(old->root, next->root, 0);
  double proof = now()-start;
  printf("%s trial=%d n=%u block=%u repeat=%u fragile=%u leaf=%u mismatch=%u repeat_mismatch=%u parse_ms=%.3f diff_ms=%.3f equal=%d proof_ms=%.3f visits=%u shared=%u\n",
         ts ? "ts" : "js", trial, n, block, work.repeat, work.fragile, work.leaf, work.mismatch, work.repeat_mismatch, parse, diff, equal, proof, visits, shared);
  assert(count == 0);
  free(ranges);
  ts_tree_delete(old);
  int saved = trial;
  trial = 0;
  TSParser *reference = make_parser(lang);
  TSTree *cold = ts_parser_parse_string(reference, NULL, s, len+1);
  verify(next, cold);
  trial = saved;
  ts_tree_delete(cold);
  ts_parser_delete(reference);
  ts_tree_delete(next);
  ts_parser_delete(parser);
  free(s);
}


// Each mutation starts from the last incremental result. The oracle is a
// clean parse of the resulting bytes with stock settings and a separate parser.
static TSPoint point_at(const char *s, unsigned pos) {
  TSPoint p = {0, 0};
  for (unsigned i = 0; i < pos; i++) {
    if (s[i] == '\n') { p.row++; p.column = 0; }
    else p.column++;
  }
  return p;
}

static void boundaries(bool ts) {
  const TSLanguage *lang = ts ? tree_sitter_typescript() : tree_sitter_javascript();
  TSParser *parser = make_parser(lang);
  TSParser *reference = make_parser(lang);
  char text[65536] = "";
  unsigned len = 0;
  unsigned boundary[5];
  for (unsigned group = 0; group < 5; group++) {
    boundary[group] = len;
    len += sprintf(text + len, "{\n");
    for (unsigned j = 0; j < 256; j++) {
      len += sprintf(text + len, "const a%u = %u;\n", j, j);
    }
    len += sprintf(text + len, "}\n");
  }
  TSTree *old = ts_parser_parse_string(parser, NULL, text, len);
  unsigned checked = 0, fallback = 0, different = 0;
  const char *sequences[][2] = {
    {"/*", "*/"}, {"const s = `", "`;"}, {"const nested = `a ${(()=>{", "})()}`;"},
    {"function outer(){\r\n", "\r\n}"}, {"// 😀\n", "/* comment */\n"},
    {"if (true) {", "} else {}"}, {"(", ")"}, {"const bad = '", "';"},
  };
  for (unsigned k = 0; k < sizeof sequences / sizeof sequences[0]; k++) {
    const char *left = sequences[k][0], *right = sequences[k][1];
    for (unsigned step = 0; step < 6; step++) {
      unsigned middle = boundary[2] + strlen(left) + 9;
      unsigned end = boundary[4] + strlen(left);
      unsigned pos = step == 0 || step == 5 ? boundary[1] : step == 1 || step == 4 ? end : middle;
      const char *insert = step == 0 ? left : step == 1 ? right : step == 2 ? "x" : "";
      unsigned remove = step == 5 ? strlen(left) : step == 4 ? strlen(right) : step == 3 ? 1 : 0;
      unsigned add = strlen(insert);
      TSInputEdit edit = {pos, pos + remove, pos + add, point_at(text, pos), point_at(text, pos + remove), {0, 0}};
      assert(pos + remove <= len && len + add < sizeof text);
      memmove(text+pos+add, text+pos+remove, len-pos-remove);
      memcpy(text+pos, insert, add);
      len = len + add - remove;
      edit.new_end_point = point_at(text, pos+add);
      ts_tree_edit(old, &edit);
      TSTree *next = ts_parser_parse_string(parser, old, text, len);
      int saved = trial;
      trial = 0;
      TSTree *cold = ts_parser_parse_string(reference, NULL, text, len);
      trial = saved;
      assert(next && cold);
      verify(next, cold);
      bool equal = !ts_node_has_error(ts_tree_root_node(old)) &&
                   !ts_node_has_error(ts_tree_root_node(next)) &&
                   same_shape(old->root, next->root, 0);
      original = old->root.ptr;
      unsigned count = 0;
      TSRange *ranges = ts_tree_get_changed_ranges(old, next, &count);
      assert(!equal || count == 0);
      checked++;
      fallback += !equal;
      different += count != 0;
      free(ranges);
      ts_tree_delete(old);
      ts_tree_delete(cold);
      old = next;
    }
    assert(!ts_node_has_error(ts_tree_root_node(old)));
  }
  printf("%s trial=%d boundaries=%u fallback=%u nonempty=%u\n",
         ts ? "ts" : "js", trial, checked, fallback, different);
  ts_tree_delete(old);
  ts_parser_delete(reference);
  ts_parser_delete(parser);
}

int main(void) {
  setbuf(stdout, NULL);
  for (unsigned ts = 0; ts <= 1; ts++) {
    for (trial = 0; trial <= 1; trial++) {
      boundaries(ts);
      bench(6343, 0, ts);
      bench(201040, 0, ts);
      bench(201040, 256, ts);
    }
  }
}
