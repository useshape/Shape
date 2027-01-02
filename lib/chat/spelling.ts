export type SpellChecker = { correct(word: string): boolean; suggest(word: string): string[] };

export function oneEdit(a: string, b: string): boolean {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { i++; j++; continue; }
        if (++edits > 1) return false;
        if (a.length >= b.length) i++;
        if (b.length >= a.length) j++;
    }
    return edits + Number(i < a.length || j < b.length) === 1;
}

export function unambiguousSuggestion(checker: SpellChecker, word: string): string | null {
    if (checker.correct(word)) return null;
    const candidates = checker.suggest(word).filter((item) => /^[a-z]+$/.test(item) && oneEdit(word, item));
    return candidates.length === 1 ? candidates[0] : null;
}
