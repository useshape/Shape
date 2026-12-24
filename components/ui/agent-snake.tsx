type Activity = "searching" | "listening" | "solving" | "idle";

export function AgentSnake({ state = "solving", size = 20, className = "" }: {
    state?: Activity;
    size?: number;
    className?: string;
}) {
    return (
        <span
            aria-hidden="true"
            className={`agent-snake ${className}`}
            data-activity={state}
            style={{ width: size, height: size }}
        >
            {[1, 0.8, 0.6, 0.4, 0.22].map((opacity, i) => (
                <i key={i} style={{ opacity, animationDelay: `calc(var(--step) * ${i - 7})` }} />
            ))}
        </span>
    );
}

export function activityState(label?: string | null, browsing?: string | null): Activity {
    if (browsing || /search|grep|find|browse|web|look|read|review/i.test(label || "")) return "searching";
    if (/think|plan|listen|wait|collect/i.test(label || "")) return "listening";
    return "solving";
}
