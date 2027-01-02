import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { getSettings, updateSettingSection } from "@/lib/settings";
import { SettingRow } from "@/features/settings/ui/shared/controls";

afterEach(() => updateSettingSection("appearance", { language: "en", translateDynamicText: false }));

it("persists a language choice and translates fixed settings without altering unknown text", () => {
    updateSettingSection("appearance", { language: "es" });
    expect(getSettings().appearance.language).toBe("es");
    const markup = renderToStaticMarkup(<SettingRow title="Privacy mode" description="src/config.ts"><span /></SettingRow>);
    expect(markup).toContain("Modo de privacidad");
    expect(markup).toContain("src/config.ts");
});
