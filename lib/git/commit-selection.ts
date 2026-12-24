export function commitSelection(paths: string[], files: { path: string; staged: boolean }[], stagedOnly = false) {
    const selected = new Set(paths);
    const staged = new Set(files.filter(file => file.staged).map(file => file.path));
    const outside = [...staged].filter(path => !selected.has(path));
    const missing = [...selected].filter(path => !staged.has(path));
    if (outside.length || (stagedOnly && missing.length)) {
        throw new Error("The index includes a different selection. Review staged files before committing.");
    }
    return stagedOnly ? [] : missing;
}
