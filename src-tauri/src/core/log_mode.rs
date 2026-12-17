/// Headless runs (`--prompt`, `--tool-harness`, or `SHAPE_LOG=agent`) print the
/// agent trace. Memory samples stay in the ram log file. A normal desktop
/// session still prints those samples.

pub fn agent_trace() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| {
        if std::env::args().any(|arg| arg == "--prompt" || arg == "--tool-harness") {
            return true;
        }
        matches!(
            std::env::var("SHAPE_LOG").ok().as_deref().map(str::trim),
            Some("agent") | Some("headless")
        )
    })
}
