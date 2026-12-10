/** A sentence for a failed desktop command. Never the raw JavaScript exception. */
export function commandErrorText(error: unknown, fallback: string): string {
    const message = error instanceof Error ? error.message : String(error ?? "");
    if (
        !message
        || message.includes("invoke")
        || message.includes("transformCallback")
        || message.startsWith("Cannot read properties of ")
    ) {
        return fallback;
    }
    return message;
}
