/**
 * Normalize conversation / event timestamps that may be seconds or ms.
 * Values below ~1e12 are treated as Unix seconds.
 */
export function toTimestampMs(ts: number): number {
    if (!Number.isFinite(ts) || ts <= 0) return Date.now();
    return ts < 1e12 ? ts * 1000 : ts;
}

export function chatDayKey(timestamp: number): string {
    const date = new Date(toTimestampMs(timestamp));
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** Chat date label like `Yesterday 6:20 AM`. */
export function formatChatStamp(timestamp: number): string {
    const date = new Date(toTimestampMs(timestamp));
    const now = new Date();
    const startOfDay = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
    const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
    const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    if (days === 0) return `Today ${time}`;
    if (days === 1) return `Yesterday ${time}`;
    if (days > 1 && days < 7) {
        return `${date.toLocaleDateString(undefined, { weekday: "long" })} ${time}`;
    }
    const sameYear = date.getFullYear() === now.getFullYear();
    const day = date.toLocaleDateString(undefined, sameYear
        ? { month: "short", day: "numeric" }
        : { month: "short", day: "numeric", year: "numeric" });
    return `${day} ${time}`;
}
