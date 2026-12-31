export type TextPosition = { line: number; character: number };

export type TextRange = {
    start: TextPosition;
    end: TextPosition;
};

/** UTF-16 offset of a 0-based line/character position in `text`. */
export function offsetAt(text: string, position: TextPosition): number {
    let offset = 0;
    let line = 0;
    while (line < position.line) {
        const next = text.indexOf("\n", offset);
        if (next < 0) return text.length;
        offset = next + 1;
        line += 1;
    }
    const lineEnd = text.indexOf("\n", offset);
    const lineLength = (lineEnd < 0 ? text.length : lineEnd) - offset;
    return offset + Math.max(0, Math.min(position.character, lineLength));
}

export function sliceRange(text: string, range: TextRange): string {
    const from = offsetAt(text, range.start);
    const to = offsetAt(text, range.end);
    return text.slice(Math.min(from, to), Math.max(from, to));
}

/** Current line, including its trailing newline when one exists. */
export function lineAt(text: string, position: TextPosition): { text: string; range: TextRange } {
    const startOffset = offsetAt(text, { line: position.line, character: 0 });
    const nextBreak = text.indexOf("\n", startOffset);
    const endOffset = nextBreak < 0 ? text.length : nextBreak + 1;
    const lineText = text.slice(startOffset, endOffset);
    const endCharacter = nextBreak < 0 ? lineText.length : lineText.length - 1;
    const endLine = nextBreak < 0 ? position.line : position.line + 1;
    return {
        text: lineText,
        range: {
            start: { line: position.line, character: 0 },
            end: nextBreak < 0
                ? { line: position.line, character: endCharacter }
                : { line: endLine, character: 0 },
        },
    };
}
