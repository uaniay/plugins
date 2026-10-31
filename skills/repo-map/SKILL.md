---
name: repo-map
description: Graph-aware code change workflow — query the knowledge graph for impact scope before modifying code, and update the graph after changes land
version: 0.1.0
triggers:
  - before changing code
  - what is the impact of
  - what depends on
  - update the graph
  - adding a new feature
  - modifying a function
  - refactor
  - fix a bug
---

# Repo Map Skill

Every code change — new feature, modification, or bug fix — must follow this workflow:

1. **Query the graph** to understand what depends on the target code
2. **Assess impact scope** before touching anything
3. **Make the change**
4. **Update the graph** to reflect the new state

The knowledge graph lives in `graphify-out/graph.json`. Use `/graphify` to build or update it.

---

## Groups

- [Before Changing Code](#before-changing-code) — always query first
- [Assessing Impact](#assessing-impact) — interpreting graph results
- [After Changing Code](#after-changing-code) — always update the graph
- [New Features](#new-features) — additional steps for additions
- [Script Reference](#script-reference) — repomap.py for symbol lookup

---

## Before Changing Code

Before modifying any file, function, or class — run these queries:

### 1. Find what references the target symbol

```bash
graphify query "what depends on <SymbolName>"
# or
graphify path "<SymbolName>" "<AffectedArea>"
```

### 2. Get the full neighbor set

```bash
graphify explain "<SymbolName>"
```

This returns:
- Files that import or call it
- Concepts it depends on
- Community it belongs to (indicates blast radius)

### 3. Generate a focused symbol map for the affected files

```bash
python3 skills/repo-map/scripts/repomap.py <repo-root> \
  --tokens 1024 \
  --chat-files <files-you-plan-to-edit> \
  --idents <SymbolName>
```

Read the output before writing a single line of code. The ranked file list shows which files are most likely to be affected.

---

## Assessing Impact

Interpret graph query results as follows:

| What you see | What it means |
|---|---|
| Target node has many incoming edges | High blast radius — changes ripple widely |
| Target is a god node | Critical — treat as breaking change, notify dependents |
| Target is isolated (few edges) | Low risk — change is contained |
| Target bridges two communities | Cross-cutting — both communities are affected |
| AMBIGUOUS edges to target | Uncertain dependencies — verify manually before changing |

**Rule:** if the target node has more than 5 incoming edges, or is in the god nodes list, pause and confirm scope with the user before proceeding.

---

## After Changing Code

Once the change is complete and tested:

### 1. Update the graph (code-only changes — no LLM needed)

```bash
/graphify --update
```

This re-runs AST extraction on changed files and rebuilds `graph.json` automatically.

### 2. Verify the graph reflects the change

```bash
graphify explain "<SymbolName>"
```

Confirm that:
- New dependencies appear as edges
- Removed dependencies are gone
- Any renamed symbols have updated node IDs

### 3. If the change added or removed public API surface

Run a full semantic update so doc/reference nodes stay in sync:

```bash
/graphify --update
```

Then re-query to confirm the graph is consistent.

---

## New Features

Adding a new function, class, or module requires extra steps:

### Before

```bash
# Check if a similar concept already exists in the graph
graphify query "find existing <concept-area>"
graphify query "what handles <intended-behavior>"
```

Avoid duplicating logic that already exists. If a similar node exists, extend it rather than creating a parallel implementation.

### After

```bash
# Verify the new symbol appears in the graph
graphify explain "<NewSymbolName>"

# Check it is correctly connected to its dependents
graphify query "what depends on <NewSymbolName>"
```

If the new symbol is not connected to anything after the update, it may be dead code or the graph query strings may need updating.

---

## Script Reference

`scripts/repomap.py` generates a ranked symbol-level map of source files, useful for getting a quick oriented view of which files are most relevant to the current task.

```
usage: repomap.py [root] [--tokens N] [--chat-files F …] [--idents I …] [--no-cache]

  root            repo root directory (default: .)
  --tokens N      token budget for output (default: 1024)
  --chat-files    files currently open — their neighbors rank higher
  --idents        symbol names mentioned — related files rank higher
  --no-cache      skip SQLite tag cache
```

Output format:

```
auth/session.py:
  class SessionManager  (line 4)
  def create_session  (line 12)
  def invalidate  (line 20)

api/routes.py:
  def login_handler  (line 8)
  def logout_handler  (line 19)
```

Files are ranked by graph importance relative to `--chat-files` and `--idents`. Use this to decide which files to read before making changes.

**Install dependencies (first time):**

```bash
uv pip install --system tree-sitter-languages networkx tiktoken
# or
python3 -m pip install tree-sitter-languages networkx tiktoken -q
```

Cache is stored as `.repomap_cache.db` in the repo root. Delete it freely — it rebuilds on next run.
