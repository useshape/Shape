import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatMessageItem } from "@/features/chat/ui/message/item";

it("places the prompt controls after the user message and hides restore without a checkpoint", () => {
    const render = (onRestore?: (index: number) => void) => renderToStaticMarkup(
        <TooltipProvider><ChatMessageItem role="user" content="A prompt" timestamp={1700000000} index={2} onRestore={onRestore} /></TooltipProvider>,
    );
    const withRestore = render(() => {});
    expect(withRestore.indexOf("A prompt")).toBeLessThan(withRestore.indexOf("Prompt details"));
    expect(withRestore).toContain("Restore to this checkpoint");
    expect(render()).not.toContain("Restore to this checkpoint");
});
