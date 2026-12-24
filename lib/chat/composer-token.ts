export function insertComposerToken(value: string, start: number, end: number, token: string) {
    const prefix = value.slice(0, start);
    const suffix = value.slice(end);
    const before = prefix && !/\s$/.test(prefix) ? prefix + " " : prefix;
    const inserted = before + token.trimEnd();
    const space = /^\s/.test(suffix) ? "" : " ";
    return {
        value: inserted + space + suffix,
        caret: inserted.length + (suffix.startsWith(" ") ? 1 : space.length),
    };
}
