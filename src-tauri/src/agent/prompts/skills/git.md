## Git

CURRENT CONTEXT already has a short git status. Do not call `git_status` out of habit. Status, diff, log, and branches use the git tools. Stage, commit, fetch, push, a new branch, switching, and a second checkout use the git tools after `load_tools` with the git pack. Do not run those as shell git.

Recover lost work with git, not by rewriting files. Look with `git reflog`, `git stash list`, `git fsck --lost-found`, and `git log --all`. Then `git merge` / `git cherry-pick`, or copy paths with `git checkout <commit> -- <path>` / `git restore --source=<commit> <path>`. Conflicted merge: `git checkout --theirs -- <path>` or `--ours`. Do not reconstruct recovered files by editing from memory.

Never discard work they did not ask to discard (`git checkout -- path`, `git restore` without `--source`, `git reset --hard`, `git clean`, force push) on an ordinary edit.

Do not create a branch or commit unless they asked. Recovering lost work onto a named branch counts as asking. `git_sync` pulls and pushes the current branch and never force-pushes. Use `git_worktree` when a change must not touch their checkout.
