export type ComposerKeyPlan = {
    preventDefault: boolean;
    /** Ghost text is accepted in this keydown, after the next value is known. */
    acceptGhost: boolean;
    /**
     * Read selection during keydown. Printable keys must stay false: the
     * character is not in the value yet, and a setState here re-renders the
     * controlled textarea so the caret jumps.
     */
    sampleCaret: boolean;
    rememberPrompt: boolean;
};

/** Decide what a composer keydown may do. Letters defer the caret to keyup. */
export function planComposerKeyDown(input: {
    key: string;
    shiftKey: boolean;
    requireModifier?: boolean;
    modifierHeld?: boolean;
    mentionOpen: boolean;
    slashOpen: boolean;
    ghost: boolean;
    atEnd: boolean;
    hasText: boolean;
}): ComposerKeyPlan {
    const menuKey =
        input.key === "Enter" ||
        input.key === "ArrowUp" ||
        input.key === "ArrowDown" ||
        input.key === "Escape";
    if ((input.mentionOpen || input.slashOpen) && menuKey) {
        return { preventDefault: true, acceptGhost: false, sampleCaret: false, rememberPrompt: false };
    }
    if (
        input.ghost &&
        input.atEnd &&
        !input.mentionOpen &&
        !input.slashOpen &&
        (input.key === "Tab" || input.key === "ArrowRight")
    ) {
        return { preventDefault: true, acceptGhost: true, sampleCaret: true, rememberPrompt: false };
    }
    return {
        preventDefault: false,
        acceptGhost: false,
        sampleCaret: false,
        rememberPrompt: input.key === "Enter" && !input.shiftKey && (!input.requireModifier || !!input.modifierHeld) && input.hasText,
    };
}
