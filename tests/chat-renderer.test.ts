import { describe, expect, it } from "vitest";
import { dedupeTerminalChunks, parseMessageContent } from "@/features/chat/ui/md/renderer";
import { WORKFLOW_CHUNK_TYPES } from "@/features/chat/ui/blocks/workflow";
import { workflowIsVisible } from "@/features/chat/ui/blocks/turn";
import { preprocessChatMarkdown, repairStreamGlitches } from "@/features/chat/ui/md/stream";

describe("parseMessageContent", () => {
    it("shows the answer inside a saved result wrapper and keeps literal examples", () => {
        const chunks = parseMessageContent("<think>Checking</think>\n<result>Slack and Gmail</result>");
        expect(chunks.filter(c => c.type === "text").map(c => c.content)).toEqual(["Slack and Gmail"]);
        const example = "Example: <result>data</result>";
        expect(parseMessageContent(example)[0]?.content).toBe(example);
    });

    it("parses redacted_thinking blocks instead of leaking closing tags", () => {
        const chunks = parseMessageContent(
            "Hello\n<think>Checking project layout</think>\n\nReady.",
        );
        const think = chunks.find((c) => c.type === "think");
        expect(think?.content).toContain("Checking project layout");
        expect(chunks.some((c) => c.type === "text" && c.content?.includes("</think>"))).toBe(false);
    });

    it("dedupes terminal commands with the same id, keeping completed over pending", () => {
        const text = [
            '<terminal_command status="pending" id="cmd-1">npx create-next-app@latest .',
            "Awaiting approval: review",
            "</terminal_command>",
            '<terminal_command status="completed" id="cmd-1">npx create-next-app@latest .',
            "</terminal_command>",
        ].join("\n");

        const chunks = parseMessageContent(text);
        const terminals = chunks.filter((c) => c.type === "terminal_command");
        expect(terminals).toHaveLength(1);
        expect(terminals[0].commandStatus).toBe("completed");
    });

    it("keeps one access request when the same id is emitted twice", () => {
        const text = [
            '<access_request id="write" title="Grant write" scope="repo">Need the source files</access_request>',
            '<access_request id="write" title="Grant write" scope="repo">Need the source files and CSS</access_request>',
            '<access_request id="env" title="Grant env" scope="env">Names only</access_request>',
        ].join("\n");
        const access = parseMessageContent(text).filter((c) => c.type === "access_request");
        expect(access).toHaveLength(2);
        expect(access.map((c) => c.commandId)).toEqual(["write", "env"]);
        expect(access[0].content).toContain("CSS");
    });

    it("dedupes duplicate pending commands with the same command text", () => {
        const cmd = "npx create-next-app@latest . --yes";
        const text = [
            `<terminal_command status="pending" id="cmd-1">${cmd}\nAwaiting approval: a</terminal_command>`,
            `<terminal_command status="pending" id="cmd-2">${cmd}\nAwaiting approval: b</terminal_command>`,
        ].join("\n");

        const chunks = parseMessageContent(text);
        const terminals = chunks.filter((c) => c.type === "terminal_command");
        expect(terminals).toHaveLength(1);
    });

    it("parses cat blocks with line ranges", () => {
        const chunks = parseMessageContent(
            '<cat path="features/chat/ui/messages/turn-workflow.tsx" start="1" end="244"></cat>',
        );
        const cat = chunks.find((c) => c.type === "cat");
        expect(cat?.content).toBe("features/chat/ui/messages/turn-workflow.tsx");
        expect(cat?.catStartLine).toBe(1);
        expect(cat?.catEndLine).toBe(244);
    });

    it("parses click-through ask_user questions", () => {
        const payload = JSON.stringify({
            questions: [
                {
                    id: "q1",
                    prompt: "What visual concept direction fits \"shape\" best?",
                    options: [
                        { id: "geo", label: "Abstract geometric shape", recommended: true },
                        { id: "morph", label: "Morphing/transforming form" },
                    ],
                },
            ],
            answers: null,
        });
        const chunks = parseMessageContent(
            `<questions id="ask-1" status="pending">\n${payload}\n</questions>`,
        );
        const q = chunks.find((c) => c.type === "question");
        expect(q?.commandId).toBe("ask-1");
        expect(q?.commandStatus).toBe("pending");
        expect(q?.questions?.[0]?.prompt).toContain("visual concept");
        expect(q?.questions?.[0]?.options[0]?.recommended).toBe(true);
    });

    it("keeps reverse-engineer steps visible and hides one short lookup", () => {
        const view = parseMessageContent(
            '<re_view tool="identify" path="bin/app.exe" summary="PE32">\nFormat\tPE32\n</re_view>',
        );
        const step = view.find((chunk) => chunk.type === "re_view");
        expect(step?.command).toBe("identify");
        expect(step?.file).toBe("bin/app.exe");
        expect(step?.query).toBe("PE32");
        expect(WORKFLOW_CHUNK_TYPES.has("re_view")).toBe(true);
        expect(workflowIsVisible(view)).toBe(true);

        const lookup = parseMessageContent('<search_result query="pricing">pricing page</search_result>');
        expect(workflowIsVisible(lookup)).toBe(false);
    });

    it("keeps a captured image as a card id instead of the bytes", () => {
        const chunks = parseMessageContent(
            '<generated_image media_id="shot-1" name="screen.png"></generated_image>',
        );
        const image = chunks.find((c) => c.type === "generated_image");
        expect(image?.mediaId).toBe("shot-1");
        expect(image?.file).toBe("screen.png");
        expect(image?.content || "").not.toContain("data:image");
    });

    it("dedupes edit_pending chunks for the same id, keeping applied over pending", () => {
        const text = [
            '<edit_pending id="e1" file="src/a.ts" status="pending"><original>a</original><replacement>b</replacement></edit_pending>',
            '<edit_pending id="e1" file="src/a.ts" status="applied"><original>a</original><replacement>b</replacement></edit_pending>',
        ].join("\n");
        const chunks = parseMessageContent(text);
        const edits = chunks.filter((c) => c.type === "edit_pending");
        expect(edits).toHaveLength(1);
        expect(edits[0].commandStatus).toBe("applied");
        expect(edits[0].file).toBe("src/a.ts");
    });
});

describe("dedupeTerminalChunks", () => {
    it("prefers higher-status terminal chunks for the same id", () => {
        const result = dedupeTerminalChunks([
            { type: "terminal_command", commandId: "cmd-1", commandStatus: "pending", command: "npm test" },
            { type: "terminal_command", commandId: "cmd-1", commandStatus: "completed", command: "npm test" },
        ]);
        expect(result).toHaveLength(1);
        expect(result[0].commandStatus).toBe("completed");
    });

    it("dedupes edit_pending by id independently from terminal commands", () => {
        const result = dedupeTerminalChunks([
            {
                type: "edit_pending",
                commandId: "e1",
                commandStatus: "pending",
                file: "a.ts",
                original: "x",
                replacement: "y",
            },
            {
                type: "edit_pending",
                commandId: "e1",
                commandStatus: "applied",
                file: "a.ts",
                original: "x",
                replacement: "y",
            },
            {
                type: "terminal_command",
                commandId: "e1",
                commandStatus: "pending",
                command: "echo",
            },
        ]);
        const edits = result.filter((c) => c.type === "edit_pending");
        const terms = result.filter((c) => c.type === "terminal_command");
        expect(edits).toHaveLength(1);
        expect(edits[0].commandStatus).toBe("applied");
        expect(terms).toHaveLength(1);
    });
});
describe("preprocessChatMarkdown", () => {
    it("strips standalone horizontal rules", () => {
        expect(preprocessChatMarkdown("Hello\n---\nWorld")).toBe("Hello\n\nWorld");
    });

    it("repairs glued duplicate stream text", () => {
        const glitched =
            "Here's a thorough analysis of your repo combined withHere's a thorough analysis of your repo combined with current best-practice research:";
        const fixed = repairStreamGlitches(glitched);
        expect(fixed).not.toContain("combined withHere's");
    });

    it("converts unicode bullets to markdown lists", () => {
        expect(preprocessChatMarkdown("• Modern stack:\nNext.js")).toContain("- Modern stack:");
    });

    it("dedents indented markdown headings", () => {
        const input = "    ## Step 3\n    - item one";
        expect(preprocessChatMarkdown(input)).toContain("## Step 3\n- item one");
    });

    it("unwraps outer prose code fence", () => {
        const input = "```\n## Title\n\nBody\n```";
        expect(preprocessChatMarkdown(input)).toBe("## Title\n\nBody");
    });

    it("strips leaked tool_code JSON fences from design-mode dumps", () => {
        const input = `Here are two concepts.

\`\`\`json
{ "tool_code": "print(render_design_previews(concepts=[
  {
\`\`\`
`;
        const out = preprocessChatMarkdown(input);
        expect(out).toContain("Here are two concepts");
        expect(out).not.toContain("tool_code");
        expect(out).not.toContain("render_design_previews");
    });

    it("hides Gemini function_calls / tool_code XML (Auto + Gemini)", () => {
        const input = [
            "Searching keys.",
            "<function_calls>",
            "<tool_code>grep_search(pattern='secret')</tool_code>",
            "</function_calls>",
            "<pre_dispatch_explanation>Looking for secrets.</pre_dispatch_explanation>",
            "Done.",
        ].join("\n");
        const out = preprocessChatMarkdown(input);
        expect(out).toContain("Searching keys");
        expect(out).toContain("Done");
        expect(out).not.toContain("function_calls");
        expect(out).not.toContain("grep_search");
        expect(out).not.toContain("pre_dispatch");
    });

    it("hides Claude/Qwen/Hermes tool_call XML", () => {
        const input = [
            "Checking weather.",
            "<tool_call>",
            '<function=get_weather>',
            "<parameter=location>Paris</parameter>",
            "</function>",
            "</tool_call>",
            "Paris looks clear.",
        ].join("\n");
        const out = preprocessChatMarkdown(input);
        expect(out).toContain("Checking weather");
        expect(out).toContain("Paris looks clear");
        expect(out).not.toContain("<tool_call");
        expect(out).not.toContain("get_weather");
    });

    it("hides DeepSeek DSML tool markup", () => {
        const fw = "\uFF5C";
        const input = [
            "Running search.",
            `<${fw}${fw}DSML${fw}${fw}tool_calls>`,
            `<${fw}${fw}DSML${fw}${fw}invoke name="web_search">`,
            `<${fw}${fw}DSML${fw}${fw}parameter name="query" string="true">news</${fw}${fw}DSML${fw}${fw}parameter>`,
            `</${fw}${fw}DSML${fw}${fw}invoke>`,
            `</${fw}${fw}DSML${fw}${fw}tool_calls>`,
            "Found three results.",
        ].join("\n");
        const out = preprocessChatMarkdown(input);
        expect(out).toContain("Running search");
        expect(out).toContain("Found three results");
        expect(out).not.toContain("DSML");
        expect(out).not.toContain("web_search");
    });

    it("hides MiniMax tool_call XML", () => {
        const input = [
            "Opening terminal.",
            "<minimax:tool_call>",
            '<invoke name="run_terminal">',
            "<parameter name=\"command\">ls</parameter>",
            "</invoke>",
            "</minimax:tool_call>",
            "Listed files.",
        ].join("\n");
        const out = preprocessChatMarkdown(input);
        expect(out).toContain("Opening terminal");
        expect(out).toContain("Listed files");
        expect(out).not.toContain("minimax");
        expect(out).not.toContain("run_terminal");
    });

    it("hides Kimi / Llama special tool tokens", () => {
        const input = [
            "Searching.",
            "<|tool_calls_section_begin|>",
            "<|tool_call_begin|>functions.web_search:0<|tool_call_argument_begin|>{\"query\":\"x\"}<|tool_call_end|>",
            "<|tool_calls_section_end|>",
            "<|python_tag|>",
            "Done.",
        ].join("\n");
        const out = preprocessChatMarkdown(input);
        expect(out).toContain("Searching");
        expect(out).toContain("Done");
        expect(out).not.toContain("<|tool_");
        expect(out).not.toContain("python_tag");
    });

    it("hides Shape list_terminals / terminal_input dumps", () => {
        const input = [
            "Waiting.",
            "<list_terminals>",
            "session_id: 1 | running: true | command: npx create-next-app",
            "</list_terminals>",
            '<terminal_input session="1">|</terminal_input>',
            "Still waiting.",
        ].join("\n");
        const out = preprocessChatMarkdown(input);
        expect(out).toContain("Waiting");
        expect(out).toContain("Still waiting");
        expect(out).not.toContain("session_id");
        expect(out).not.toContain("terminal_input");
    });

    it("preserves intentional Shape UI tags for the chunk parser", () => {
        const input = 'Before\n<terminal_command status="pending" id="c1">npm test</terminal_command>\nAfter';
        // strip path must not erase terminal_command — parseMessageContent owns that.
        const out = preprocessChatMarkdown(input);
        expect(out).toContain("<terminal_command");
        expect(out).toContain("npm test");
    });

    it("does not leak edit_file error excerpts that wrap markdown fences", () => {
        const css = `@import 'tailwindcss';\n${"body{color:red}".repeat(80)}`;
        const content = [
            "Working on styles.",
            "<tool_result>",
            "[edit_file] ERROR: Could not apply the edit to app/globals.css. Reason: Incomplete SEARCH/REPLACE block.",
            "Nearest region of the current file (40 lines around best match):",
            "```",
            css,
            "```",
            "Call read_file for the full content before retrying.",
            "</tool_result>",
            "Retrying the edit.",
        ].join("\n");

        const chunks = parseMessageContent(content);
        const text = chunks
            .filter((c) => c.type === "text")
            .map((c) => c.content)
            .join("");
        expect(text).toContain("Working on styles");
        expect(text).toContain("Retrying the edit");
        expect(text).not.toContain("[edit_file]");
        expect(text).not.toContain("@import");
        expect(text).not.toContain("Incomplete SEARCH");

        const md = preprocessChatMarkdown(content);
        expect(md).toContain("Working on styles");
        expect(md).toContain("Retrying the edit");
        expect(md).not.toContain("@import");
        expect(md).not.toContain("[edit_file]");
    });
});
