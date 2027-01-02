import "./agent-status.css";

type Activity = "searching" | "listening" | "solving" | "editing" | "testing" | "running" | "idle";

// Frames from cli-kit agents.js, Copyright 2026 Ben Gordon, MIT.
const animations: Record<Activity, string[]> = {
    listening: ["◌", "○", "◎", "◉", "●", "◉", "◎", "○"],
    solving: ["◌", "○", "◎", "◉", "●", "◉", "◎", "○"],
    idle: ["◌", "○", "◎", "◉", "●", "◉", "◎", "○"],
    searching: ["◐", "◓", "◑", "◒", "◐", "◓", "◑", "◒"],
    editing: ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"],
    testing: ["○", "◔", "◑", "◕", "●", "●", "✔", "✔"],
    running: ["|", "/", "–", "\\", "|", "/", "–", "\\"],
};

export function AgentSnake({ state = "solving", size = 12, className = "" }: {
    state?: Activity;
    size?: number;
    className?: string;
}) {
    return (
        <span aria-hidden="true" data-activity={state} className={`agent-status-mark ${className}`} style={{ width: size, height: size, fontSize: size }}>
            {animations[state].map((frame, index) => <span key={index} style={{ animationDelay: `${index * 120}ms` }}>{frame}</span>)}
        </span>
    );
}

export function activityState(label?: string | null, browsing?: string | null): Activity {
    if (/\b(test|check|verif)\w*/i.test(label || "")) return "testing";
    if (/\b(edit|writ|chang|patch|creat)\w*/i.test(label || "")) return "editing";
    if (/\b(run|command|terminal|install|build)\w*/i.test(label || "")) return "running";
    if (browsing || /\b(search|grep|find|brows|web|look|read|review)\w*/i.test(label || "")) return "searching";
    if (/\b(think|plan|listen|wait|collect)\w*/i.test(label || "")) return "listening";
    return "solving";
}
