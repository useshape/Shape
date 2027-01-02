"use client";

import { memo } from "react";
import Galaxy from "./Galaxy";

export const Starfield = memo(function Starfield() {
    return (
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
            <Galaxy starColors={["#ffffff"]} mouseInteraction={false} clickWarp={false} dpr={1} />
        </div>
    );
});
