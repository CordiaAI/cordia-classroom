"""H3 schema guard: every column the backend selects, orders by, filters on or writes must exist in the database schema
the repo describes. WHY: on 2026-12-11 the Tutor ordered study_guides by updated_at, a column no migration made; every test
mocks the database, so nothing noticed until production answered 42703 for every class-picked message.

The schema is built the way production got it: supabase/schema/live-2026-11.sql (the read-only snapshot of the live tables on
2026-11-05, the baseline for the tables created before migrations were kept) plus every supabase/migrations/*.sql in name
order (create table, alter table add / drop / rename column, rename table, drop table). Nothing is read from a database.

The code side is static (ast): every `.table("<t>")` chain in backend/ is followed outward and the columns named in
select("a,b,alias:c,rel(x,y)"), order(), eq/neq/gt/gte/lt/lte/like/ilike/is_/in_/contains/contained_by/overlaps(), or_("a.eq.1,..."),
on_conflict= and the keys of update/insert/upsert dicts (literal, or a dict the same function built under a name) are checked.
select("*") and count= are fine. A name that cannot be resolved statically (a table or column held in a variable) is skipped
and counted, never guessed at. Runs in about a second. Nothing here needs the network."""
import ast
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASELINE = ROOT / "supabase" / "schema" / "live-2026-11.sql"
MIGRATIONS = ROOT / "supabase" / "migrations"
BACKEND = ROOT / "backend"

FILTERS = {"eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "is_", "in_", "contains", "contained_by", "overlaps",
           "match", "not_", "ilike_all_of", "ilike_any_of", "like_all_of", "like_any_of", "range_gt", "range_gte", "range_lt",
           "range_lte", "range_adjacent", "text_search", "fts", "plfts", "phfts", "wfts"}
WRITES = {"update", "insert", "upsert"}
SKIP_TABLE_LINE = re.compile(r"^(constraint|primary\s+key|unique|foreign\s+key|check|like|exclude)\b", re.I)


# ----------------------------------------------------------------------------------------------------------- the schema
def _strip_comments(sql):
    sql = re.sub(r"/\*.*?\*/", " ", sql, flags=re.S)
    return re.sub(r"--[^\n]*", " ", sql)


def _split_top(text, sep=","):
    """Split on `sep` outside parentheses and quotes."""
    parts, depth, quote, start = [], 0, None, 0
    for i, ch in enumerate(text):
        if quote:
            if ch == quote:
                quote = None
        elif ch in "'\"":
            quote = ch
        elif ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        elif ch == sep and depth == 0:
            parts.append(text[start:i])
            start = i + 1
    parts.append(text[start:])
    return [p.strip() for p in parts if p.strip()]


def _name(raw):
    return raw.strip().strip('"').split(".")[-1].strip('"').lower()


def _table_body(text, open_at):
    """The text between the parenthesis at open_at and its match."""
    depth = 0
    for i in range(open_at, len(text)):
        depth += text[i] == "("
        depth -= text[i] == ")"
        if depth == 0:
            return text[open_at + 1:i]
    return text[open_at + 1:]


def parse_schema(sql_files):
    """{table: {column, ...}} after applying the files in order; a view maps to None (its columns are not checked)."""
    tables = {}
    ident = r'((?:"?\w+"?\.)?"?\w+"?)'
    create = re.compile(r"create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?" + ident + r"\s*\(", re.I)
    alter = re.compile(r"alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?" + ident + r"\s+(.*)", re.I | re.S)
    view = re.compile(r"create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?" + ident, re.I)
    drop_table = re.compile(r"drop\s+table\s+(?:if\s+exists\s+)?(.*)", re.I | re.S)
    for path in sql_files:
        text = _strip_comments(path.read_text())
        for m in create.finditer(text):
            columns = set()
            for item in _split_top(_table_body(text, m.end() - 1)):
                if not SKIP_TABLE_LINE.match(item):
                    columns.add(_name(item.split()[0]))
            tables.setdefault(_name(m.group(1)), set()).update(columns)
        for m in view.finditer(text):  # a view's columns come from its select: the table is known, its columns are not checked
            tables.setdefault(_name(m.group(1)), None)
        # alter / drop statements: split on ';' (a DO block's inner statements split too, which is what we want)
        for stmt in text.split(";"):
            d = drop_table.search(stmt) if re.match(r"\s*drop\s+table", stmt, re.I) else None
            if d:
                for t in _split_top(re.sub(r"\b(cascade|restrict)\b", "", d.group(1), flags=re.I)):
                    tables.pop(_name(t), None)
                continue
            m = alter.search(stmt)
            if not m:
                continue
            table = _name(m.group(1))
            for action in _split_top(m.group(2)):
                a = re.match(r"add\s+column\s+(?:if\s+not\s+exists\s+)?(\"?\w+\"?)", action, re.I)
                if a:
                    tables.setdefault(table, set()).add(_name(a.group(1)))
                    continue
                a = re.match(r"drop\s+column\s+(?:if\s+exists\s+)?(\"?\w+\"?)", action, re.I)
                if a:
                    tables.get(table, set()).discard(_name(a.group(1)))
                    continue
                a = re.match(r"rename\s+(?:column\s+)?(\"?\w+\"?)\s+to\s+(\"?\w+\"?)\s*$", action, re.I)
                if a and not re.match(r"rename\s+to\b", action, re.I):
                    cols = tables.setdefault(table, set())
                    cols.discard(_name(a.group(1)))
                    cols.add(_name(a.group(2)))
                    continue
                a = re.match(r"rename\s+to\s+(\"?\w+\"?)\s*$", action, re.I)
                if a:
                    tables[_name(a.group(1))] = tables.pop(table, set())
                    table = _name(a.group(1))
    return tables


def schema_files(skip=()):
    return [BASELINE] + [p for p in sorted(MIGRATIONS.glob("*.sql")) if p.name not in skip]


# ------------------------------------------------------------------------------------------------------------ the code
def _module_strings(tree):
    out = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            value = _const_str(node.value, out)
            if value is not None:
                out[node.targets[0].id] = value
    return out


def _const_str(node, names):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Name):
        return names.get(node.id)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left, right = _const_str(node.left, names), _const_str(node.right, names)
        return left + right if left is not None and right is not None else None
    if isinstance(node, ast.JoinedStr):
        parts = []
        for v in node.values:
            piece = _const_str(v.value if isinstance(v, ast.FormattedValue) else v, names)
            if piece is None:
                return None
            parts.append(piece)
        return "".join(parts)
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "join" and node.args \
            and isinstance(node.args[0], (ast.List, ast.Tuple)):
        sep = _const_str(node.func.value, names)
        items = [_const_str(e, names) for e in node.args[0].elts]
        return sep.join(items) if sep is not None and None not in items else None
    return None


def select_columns(text):
    """(plain columns, [(relation, inner text)]) of a PostgREST select string."""
    columns, embeds = [], []
    for item in _split_top(text):
        embedded = re.match(r"^(?:\w+:)?(\w+)(?:![\w.]+)*(?:!inner|!left)?\s*\((.*)\)\s*$", item, re.S)
        if embedded:
            embeds.append((embedded.group(1), embedded.group(2)))
            continue
        item = re.sub(r"::\w+$", "", item).strip()
        if ":" in item:  # alias:column
            item = item.split(":", 1)[1].strip()
        item = item.split("->")[0].strip()  # json path: col->a->>b
        if item and item != "*":
            columns.append(item)
    return columns, embeds


def or_columns(text):
    out = []
    for item in _split_top(text):
        inner = re.match(r"^(?:and|or|not\.and|not\.or)\((.*)\)$", item, re.S)
        if inner:
            out.extend(or_columns(inner.group(1)))
        elif "." in item:
            out.append(item.split(".")[0])
    return out


# Functions that take a column list and run the select themselves: (module, name) -> (table or ("arg", index), index of the
# columns argument, default columns or None). A call with a literal columns argument is checked like a .select() there.
HELPERS = {
    ("access", "_profile_row"): ("user_profiles", 2, None),
    ("quiz", "_guide_columns"): ("study_guides", 3, None),
    ("practice", "_owned_guide"): ("study_guides", 2, None),
    ("chat", "_owned_guide"): ("study_guides", 2, "id,title,folder_id"),
    ("chat", "_owned_row"): (("arg", 0), 1, None),
    ("guide_access", "load"): ("study_guides", 2, ("guide_access", "GUIDE_COLUMNS")),
    ("discover", "_by_id"): (("arg", 1), 2, None),
    ("account_export", "_rows"): (("arg", 1), 2, None),
    ("memory_context", "_search"): (("arg", 1), 2, None),
}


def _imported_strings(tree, by_module):
    """String constants this module imports from another backend module (matched on the module's last name)."""
    out = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            source = by_module.get(node.module.split(".")[-1], {})
            for alias in node.names:
                if alias.name in source:
                    out[alias.asname or alias.name] = source[alias.name]
    return out


class Scanner(ast.NodeVisitor):
    def __init__(self, path, tree, by_module=None):
        self.path = path
        self.module_names = {**_imported_strings(tree, by_module or {}), **_module_strings(tree)}
        self.names = self.module_names
        self.tree = tree
        self.by_module = by_module or {}
        self.accessors = {}  # def _chats(): return db().table("tutor_chats")  ->  {"_chats": "tutor_chats"}
        for fn in ast.walk(tree):
            if isinstance(fn, ast.FunctionDef) and not fn.args.args:
                body = [b for b in fn.body if not (isinstance(b, ast.Expr) and isinstance(b.value, ast.Constant))]
                if len(body) == 1 and isinstance(body[0], ast.Return) and isinstance(body[0].value, ast.Call):
                    inner = body[0].value
                    if isinstance(inner.func, ast.Attribute) and inner.func.attr == "table" and inner.args \
                            and isinstance(inner.args[0], ast.Constant) and isinstance(inner.args[0].value, str):
                        self.accessors[fn.name] = inner.args[0].value
        self.found = []        # (table, column, kind, line)
        self.unresolved = []   # (line, what)
        self.parents = {}
        self.scopes = [tree]
        for parent in ast.walk(tree):
            for child in ast.iter_child_nodes(parent):
                self.parents[child] = parent
        self.visit(tree)

    def _scope(self, node):
        while node in self.parents:
            node = self.parents[node]
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
                return node
        return self.scopes[0]

    def _dict_keys(self, node, scope, depth=0):
        """Literal keys of a dict argument; None when it cannot be known. Follows a name to the dicts the function built."""
        if isinstance(node, ast.Dict):
            keys = set()
            for k, v in zip(node.keys, node.values):
                if k is None:  # **spread
                    sub = self._dict_keys(v, scope, depth + 1) if depth < 3 else None
                    if sub is None:
                        return None
                    keys |= sub
                else:
                    s = _const_str(k, self.names)
                    if s is None:
                        return None
                    keys.add(s)
            return keys
        if isinstance(node, (ast.List, ast.Tuple)):
            keys = set()
            for e in node.elts:
                sub = self._dict_keys(e, scope, depth + 1)
                if sub is None:
                    return None
                keys |= sub
            return keys
        if isinstance(node, ast.Name) and depth < 3:
            keys, seen = set(), False
            for n in ast.walk(scope):
                if isinstance(n, ast.Assign):
                    for t in n.targets:
                        if isinstance(t, ast.Name) and t.id == node.id:
                            sub = self._dict_keys(n.value, scope, depth + 1)
                            if sub is None:
                                return None
                            keys |= sub
                            seen = True
                        elif isinstance(t, ast.Subscript) and isinstance(t.value, ast.Name) and t.value.id == node.id:
                            s = _const_str(t.slice, self.names)
                            if s is None:
                                return None
                            keys.add(s)
                elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and isinstance(n.func.value, ast.Name) \
                        and n.func.value.id == node.id and n.func.attr == "update" and n.args:
                    sub = self._dict_keys(n.args[0], scope, depth + 1)
                    if sub is None:
                        return None
                    keys |= sub
            return keys if seen else None
        return None

    def _local_strings(self, scope):
        """Names the function assigns exactly one constant string to (module and imported constants are the base)."""
        seen, out = {}, dict(self.module_names)
        for n in ast.walk(scope):
            if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name):
                seen.setdefault(n.targets[0].id, []).append(_const_str(n.value, out))
        for name, values in seen.items():
            if len(values) == 1 and values[0] is not None:
                out[name] = values[0]
            elif name in out:
                del out[name]
        return out

    def _loop_tables(self, node, call):
        """Strings the enclosing `for table in (...)` / `for table, x in ((...), ...)` loop gives the name; None when not literal."""
        if not isinstance(node, ast.Name):
            return None
        enclosing, cursor = [], call
        while cursor in self.parents:
            cursor = self.parents[cursor]
            if isinstance(cursor, ast.For):
                enclosing.append(cursor)
        for n in enclosing:
            targets = n.target.elts if isinstance(n.target, ast.Tuple) else [n.target]
            index = next((i for i, t in enumerate(targets) if isinstance(t, ast.Name) and t.id == node.id), None)
            if index is None:
                continue
            seq = n.iter
            if isinstance(seq, ast.Name):  # a module-level literal list / tuple
                seq = next((m.value for m in self.tree.body if isinstance(m, ast.Assign) and len(m.targets) == 1
                            and isinstance(m.targets[0], ast.Name) and m.targets[0].id == seq.id), None)
            if not isinstance(seq, (ast.List, ast.Tuple)):
                return None
            out = []
            for item in seq.elts:
                cell = item.elts[index] if isinstance(item, (ast.Tuple, ast.List)) and len(targets) > 1 and index < len(item.elts) \
                    else item if len(targets) == 1 else None
                value = _const_str(cell, self.names) if cell is not None else None
                if value is None:
                    return None
                out.append(value)
            return out
        return None

    def _helper_call(self, call):
        f = call.func
        if isinstance(f, ast.Name):
            key = (self.path.stem, f.id)
        elif isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name):
            key = (f.value.id, f.attr)
        else:
            return
        if key not in HELPERS or (isinstance(f, ast.Name) and self.path.stem != key[0]):
            return
        table_spec, index, default = HELPERS[key]
        scope = self._scope(call)
        self.names = self._local_strings(scope)

        def arg(i):
            return call.args[i] if i < len(call.args) else next((k.value for k in call.keywords if k.arg is None), None)
        columns_node = call.args[index] if index < len(call.args) else None
        if columns_node is None:
            if default is None:
                return
            text = default if isinstance(default, str) else self.by_module[default[0]][default[1]]
        else:
            text = _const_str(columns_node, self.names)
        tables = [table_spec] if isinstance(table_spec, str) else None
        if tables is None:
            node = arg(table_spec[1])
            name = _const_str(node, self.names) if node is not None else None
            tables = [name] if name else self._loop_tables(node, call)
        if text is None or not tables:
            self.unresolved.append((call.lineno, f"{key[1]}() columns or table in a variable"))
            return
        for table in tables:
            self._select(table, text, call.lineno)

    def visit_Call(self, call):
        self.generic_visit(call)
        f = call.func
        self._helper_call(call)
        if isinstance(f, ast.Name) and f.id in self.accessors and not call.args:
            self.names = self._local_strings(self._scope(call))
            self._chain(call, self.accessors[f.id], self._scope(call))
            return
        if not (isinstance(f, ast.Attribute) and f.attr == "table" and call.args):
            return
        scope = self._scope(call)
        self.names = self._local_strings(scope)
        table = _const_str(call.args[0], self.names)
        if table is None:
            candidates = self._loop_tables(call.args[0], call)
            if not candidates:
                self.unresolved.append((call.lineno, "table name in a variable"))
            for candidate in candidates or ():
                self._chain(call, candidate, scope)
            return
        self._chain(call, table, scope)

    def _chain(self, call, table, scope):
        node = call
        while True:  # follow .method(...) and .attr chains outward
            parent = self.parents.get(node)
            if not (isinstance(parent, ast.Attribute) and parent.value is node):
                break
            outer = self.parents.get(parent)
            if isinstance(outer, ast.Call) and outer.func is parent:
                self._method(table, parent.attr, outer, scope)
                node = outer
            else:
                node = parent

    def _add(self, table, column, kind, line):
        self.found.append((table, column, kind, line))

    def _method(self, table, method, call, scope):
        line = call.lineno
        arg = call.args[0] if call.args else None
        if method == "select" and arg is not None:
            text = _const_str(arg, self.names)
            if text is None:
                self.unresolved.append((line, "select columns in a variable"))
                return
            self._select(table, text, line)
        elif method == "order" and arg is not None:
            col = _const_str(arg, self.names)
            self._add(table, col, "order", line) if col else self.unresolved.append((line, "order column in a variable"))
        elif method in FILTERS and arg is not None:
            col = _const_str(arg, self.names)
            if col:
                self._add(table, col.split("->")[0], "filter", line)
            else:
                self.unresolved.append((line, f"{method} column in a variable"))
        elif method == "or_" and arg is not None:
            text = _const_str(arg, self.names)
            if text is None:
                self.unresolved.append((line, "or_ filter in a variable"))
            else:
                for col in or_columns(text):
                    self._add(table, col, "filter", line)
        elif method in WRITES and arg is not None:
            keys = self._dict_keys(arg, scope)
            if keys is None:
                self.unresolved.append((line, f"{method} row in a variable"))
            for key in keys or ():
                self._add(table, key, method, line)
            for kw in call.keywords:
                if kw.arg == "on_conflict":
                    text = _const_str(kw.value, self.names)
                    for col in (text or "").split(","):
                        if col.strip():
                            self._add(table, col.strip(), "on_conflict", line)

    def _select(self, table, text, line):
        columns, embeds = select_columns(text)
        for col in columns:
            self._add(table, col, "select", line)
        for relation, inner in embeds:
            if relation in SCHEMA:  # an embedded table named like the table; a foreign-key alias is skipped
                self._select(relation, inner, line)


def scan_backend():
    found, unresolved = [], []
    paths = [p for p in sorted(BACKEND.rglob("*.py")) if "__pycache__" not in p.parts and ".venv" not in p.parts]
    trees = {p: ast.parse(p.read_text(), filename=str(p)) for p in paths}
    by_module = {p.stem: _module_strings(t) for p, t in trees.items()}
    for path in paths:
        scanner = Scanner(path, trees[path], by_module)
        rel = str(path.relative_to(ROOT))
        found += [(t, c, k, rel, line) for t, c, k, line in scanner.found]
        unresolved += [(rel, line, what) for line, what in scanner.unresolved]
    return found, unresolved


def missing_columns(schema, found):
    bad = {}
    for table, column, kind, rel, line in found:
        if table not in schema:
            bad.setdefault((table, "(table)"), []).append(f"{rel}:{line} {kind}")
        elif schema[table] is not None and column.lower() not in schema[table]:
            bad.setdefault((table, column), []).append(f"{rel}:{line} {kind}")
    return bad


SCHEMA = parse_schema(schema_files())


class SchemaColumnTests(unittest.TestCase):
    def test_every_column_the_backend_names_exists_in_the_migrations(self):
        found, _ = scan_backend()
        self.assertGreater(len(found), 500, "the scanner found almost nothing: it is broken, not the schema")
        bad = missing_columns(SCHEMA, found)
        lines = [f"{t}.{c}: {', '.join(sorted(set(where))[:4])}" for (t, c), where in sorted(bad.items())]
        self.assertEqual(lines, [], "columns the backend uses that no migration or schema snapshot creates:\n  " + "\n  ".join(lines))

    def test_the_guard_catches_the_incident(self):
        """Without migration A the 2026-12-11 outage is exactly what it reports (proves the guard is not vacuous)."""
        before = parse_schema(schema_files(skip={"20261211232500_study_guides_updated_at.sql"}))
        self.assertNotIn("updated_at", before["study_guides"])
        found, _ = scan_backend()
        bad = missing_columns(before, found)
        self.assertIn(("study_guides", "updated_at"), bad)
        self.assertTrue(any("chat.py" in where for where in bad[("study_guides", "updated_at")]))
        self.assertIn("updated_at", SCHEMA["study_guides"])

    def test_the_schema_parser_follows_adds_renames_and_drops(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            one, two = Path(tmp, "1.sql"), Path(tmp, "2.sql")
            one.write_text("create table public.t (id uuid primary key, a text not null default 'x,y', b jsonb default '{}'::jsonb,"
                           " constraint t_fk foreign key (a) references public.u(id), check (a <> ''));\n-- add column z\n")
            two.write_text("alter table public.t add column if not exists c int, add column d numeric(5,2) default 1;\n"
                           "alter table public.t rename column a to a2;\nalter table public.t drop column if exists b;\n"
                           "do $$ begin if true then alter table public.t add column e text; end if; end $$;\n"
                           "create table public.gone (id int);\ndrop table if exists public.gone;\n"
                           "alter table public.t rename to t2;\n")
            schema = parse_schema([one, two])
        self.assertEqual(schema, {"t2": {"id", "a2", "c", "d", "e"}})

    def test_the_select_reader_handles_stars_aliases_casts_and_embeds(self):
        self.assertEqual(select_columns("*"), ([], []))
        self.assertEqual(select_columns("id, title:name, n::text, folders(name,id), data->a"),
                         (["id", "name", "n", "data"], [("folders", "name,id")]))
        self.assertEqual(or_columns("a.eq.1,and(b.is.null,c.gt.2)"), ["a", "b", "c"])

    def test_the_known_gaps_are_few(self):
        """Names the scanner cannot read statically are listed in the failure of this test only when they grow, so a new
        `.table(variable)` is a decision someone makes on purpose."""
        _, unresolved = scan_backend()
        self.assertLess(len(unresolved), 110, "more than 110 unresolved names (101 on 2026-12-11): new query sites the scanner cannot read, so their columns go unchecked; make them literal or teach the scanner")


if __name__ == "__main__":
    unittest.main()
