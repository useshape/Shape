/** Optional agent tools a user can turn off. Core file/edit/terminal tools stay on. */
export const OPTIONAL_TOOL_GROUPS = [
    {
        id: "images",
        title: "Image generation",
        description: "Create, edit, and save pictures.",
        tools: ["generate_image", "edit_image", "generate_svg", "save_media"],
    },
    {
        id: "maps",
        title: "Maps",
        description: "Show a place on a map.",
        tools: ["show_map"],
    },
    {
        id: "subagents",
        title: "Subagents",
        description: "Spawn helper agents for side work.",
        tools: ["spawn_subagent", "message_subagent", "stop_subagent"],
    },
    {
        id: "choices",
        title: "Choice prompts",
        description: "Ask you to pick between options.",
        tools: ["decide"],
    },
    {
        id: "followups",
        title: "Follow-up reminders",
        description: "Schedule a later check-in.",
        tools: ["schedule_followup"],
    },
    {
        id: "todos",
        title: "Task lists",
        description: "Keep a todo list in the chat.",
        tools: ["update_todos"],
    },
    {
        id: "design",
        title: "Design previews",
        description: "Render UI previews while designing.",
        tools: ["render_design_previews"],
    },
    {
        id: "plugins",
        title: "Plugins",
        description: "Call connected plugin actions.",
        tools: ["plugin_list", "plugin_search", "plugin_tools", "plugin_run", "plugin_connect"],
    },
    {
        id: "showImages",
        title: "Show images",
        description: "Display images in the chat.",
        tools: ["show_images"],
    },
] as const;

export type OptionalToolGroupId = (typeof OPTIONAL_TOOL_GROUPS)[number]["id"];

export function disabledToolNames(disabledGroups: string[] | undefined): string[] {
    if (!disabledGroups?.length) return [];
    const wanted = new Set(disabledGroups);
    return OPTIONAL_TOOL_GROUPS.filter((group) => wanted.has(group.id)).flatMap((group) => [...group.tools]);
}
