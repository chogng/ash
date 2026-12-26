"""Count native Tree-sitter operations in a disposable copy of the locked runtime."""

import argparse
import shutil
import signal
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory


def insert(path, marker, code):
    source = path.read_text()
    if source.count(marker) != 1:
        raise ValueError(f"Check instrumentation point in {path.name}: {marker}")
    path.write_text(source.replace(marker, code + "\n" + marker))


def audit(runtime, archive, scratch, experiment):
    src = scratch / "src"
    shutil.copytree(runtime / "src", src)
    if experiment:
        insert(
            src / "parser.c",
            '    LOG("state_mismatch sym:%s", TREE_NAME(tree));',
            """
    work.mismatch++;
    work.repeat_mismatch += strstr(TREE_NAME(tree), "repeat") != NULL;""",
        )
        insert(
            src / "parser.c", '      reason = "is_fragile";', "      work.fragile++;"
        )
        insert(
            src / "parser.c",
            "      reusable_node_advance_past_leaf(&self->reusable_node);",
            "      work.leaf++;",
        )
        insert(
            src / "parser.c",
            "          bool end_of_non_terminal_extra = lookahead.ptr == NULL;",
            """
          if (trial && table_entry.action_count == 2 && strstr(SYM_NAME(action.reduce.symbol), "repeat")) {
            TSParseAction other = table_entry.actions[1 - i];
            if (other.type == TSParseActionTypeShift && other.shift.repetition) is_fragile = false;
          }""",
        )
    insert(
        src / "parser.c",
        "          bool is_fragile = table_entry.action_count > 1;",
        """
          if (table_entry.action_count == 2 && strstr(SYM_NAME(action.reduce.symbol), "repeat")) {
            TSParseAction other = table_entry.actions[1 - i];
            work.repeat_shift += other.type == TSParseActionTypeShift && other.shift.repetition;
          }""",
    )
    insert(
        src / "parser.c",
        "    if (is_fragile || pop.size > 1 || initial_version_count > 1) {",
        """
    if (strstr(SYM_NAME(symbol), "repeat")) {
      work.repeat++;
      work.conflict += is_fragile;
      work.paths += pop.size > 1;
      work.versions += initial_version_count > 1;
      work.inherited += parent.ptr->fragile_left || parent.ptr->fragile_right;
    }""",
    )
    insert(
        src / "get_changed_ranges.c",
        "    return IteratorMayDiffer;",
        """
    work.marked += ts_subtree_has_changes(old_tree);
    work.none += old_state == TS_TREE_STATE_NONE || new_state == TS_TREE_STATE_NONE;
    work.padding += old_iter->in_padding;
    work.root += old_tree.ptr == original;
    work.root_padding += old_tree.ptr == original && old_iter->in_padding;
    """,
    )
    insert(
        src / "get_changed_ranges.c",
        "    switch (comparison) {",
        """
    work.comparisons++;
    work.descents += comparison == IteratorMayDiffer;
    work.matches += comparison == IteratorMatches;""",
    )
    # Contiguous ASCII isolates native operations from Rope reads and Rust caches.
    driver = scratch / "work.c"
    header = r"""
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
static int trial;
static const void *original;
static struct {
  unsigned mismatch, repeat_mismatch, fragile, leaf;
  unsigned repeat, repeat_shift, conflict, paths, versions, inherited;
  unsigned comparisons, descents, matches, marked, none, padding, root, root_padding;
} work;
#include "src/lib.c"
extern const TSLanguage *tree_sitter_javascript(void);
extern const TSLanguage *tree_sitter_typescript(void);

static char *fixture(unsigned n, unsigned block, bool compact, unsigned *length) {
  char *s = malloc((size_t)n * 64 + 2);
  unsigned len = 0;
  for (unsigned i = 0; i < n; ++i) {
    if (i && !compact) s[len++] = '\n';
    if (block && i % block == 0) len += sprintf(s + len, "{\n");
    len += sprintf(s + len, "const value%u = %u;", i, i ? i : n);
    if (block && ((i+1) % block == 0 || i+1 == n)) len += sprintf(s + len, "\n}");
  }
  *length = len;
  return s;
}
"""
    control = r"""
static void run(unsigned n, unsigned block, bool ts, bool compact) {
  unsigned len;
  char *s = fixture(n, block, compact, &len);
  TSParser *parser = ts_parser_new();
  assert(ts_parser_set_language(parser, ts ? tree_sitter_typescript() : tree_sitter_javascript()));
  TSTree *old = ts_parser_parse_string(parser, NULL, s, len);
  assert(old && !ts_node_has_error(ts_tree_root_node(old)));
  unsigned row = block != 0, pos = 11 + 2*row;
  TSInputEdit edit = {pos, pos, pos+1, {row,11}, {row,11}, {row,12}};
  ts_tree_edit(old, &edit);
  memmove(s+pos+1, s+pos, len-pos);
  s[pos] = 'x';
  memset(&work, 0, sizeof work);
  TSTree *next = ts_parser_parse_string(parser, old, s, len+1);
  assert(next && !ts_node_has_error(ts_tree_root_node(next)));
  original = old->root.ptr;
  unsigned count = 0;
  TSRange *ranges = ts_tree_get_changed_ranges(old, next, &count);
  printf("%s n=%u block=%u compact=%d repeat=%u conflict=%u repeat_shift=%u paths=%u versions=%u inherited=%u "
         "comparisons=%u matches=%u uncertain=%u marked=%u none=%u padding=%u root=%u root_padding=%u ranges=%u\n",
         ts ? "ts" : "js", n, block, compact, work.repeat, work.conflict, work.repeat_shift, work.paths,
         work.versions, work.inherited, work.comparisons, work.matches, work.descents,
         work.marked, work.none, work.padding, work.root, work.root_padding, count);
  assert(count == 0);
  free(ranges);
  ts_tree_delete(old);
  ts_tree_delete(next);
  ts_parser_delete(parser);
  free(s);
}
int main(void) {
  for (unsigned ts = 0; ts <= 1; ++ts) {
    run(6343, 0, ts, false);
    run(201040, 0, ts, false);
    run(201040, 64, ts, false);
    run(201040, 256, ts, false);
    run(201040, 1024, ts, false);
    run(201040, 0, ts, true);
  }
}
"""
    if experiment:
        control = Path(__file__).with_name("tree-sitter-trial.c").read_text()
    driver.write_text(header + control)
    binary = scratch / "work"
    subprocess.run(
        [
            "cc",
            "-O2",
            "-I",
            runtime / "include",
            "-I",
            src,
            driver,
            archive,
            "-o",
            binary,
        ],
        check=True,
    )
    subprocess.run([binary], check=True)


def interrupt(signum, frame):
    raise KeyboardInterrupt


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument(
        "--experiment",
        action="store_true",
        help="Test repeat reuse against cold parses",
    )
    args.add_argument("runtime", type=Path)
    args.add_argument("archive", type=Path)
    options = args.parse_args()
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, interrupt)
    with TemporaryDirectory(prefix="ash-tree-work-") as tmp:
        audit(options.runtime, options.archive, Path(tmp), options.experiment)
