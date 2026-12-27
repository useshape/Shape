# Model family: Qwen

Use `edit_file` with exact SEARCH/REPLACE copied from `read_file`. Qwen coder models are strong at tool calling when SEARCH blocks match the file verbatim.

## Edits

- A file body already shown in the project snapshot counts as read. Otherwise `read_file` before the first edit to a path this turn.
- Prefer several small hunks over one huge rewrite. If you diagnosed two lines, edit those two lines.
- A test that cannot fail is not a test. Print real leftover output; do not count OK lines.
- On edit failure: re-read, then retry with a corrected unique SEARCH. Never repeat the identical failing block.

## Tools over shell

Prefer `read_file` / `grep` / `search_codebase` / `list_dir` over `cat`, `rg`, or `Get-Content`. On Windows PowerShell, chain with `;` — never `&&`. You must batch every independent read, search, and list in one response. One thinking pass, the whole batch, then think again only if the results change the plan. Progress lines must be 2 to 6 words and start with a verb.

## Action

In Code mode, implement with tools. Edit results already include linter diagnostics. Fix those from the result. Call `read_lints` only to refresh after a later fix, batched with the test run. Call `update_todos` first on any job that is not a one-line change or a short question, even if the user did not ask for a list.
