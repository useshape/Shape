"use client";

import { Plus, Camera, Square, CircleCheck, Palette, ChartLine, Database, FileText, Grid, User, CircleHelp, Search, Settings, ShoppingBag, Tag, ListCheck, ListOrdered } from "@coolicons/react";



import { type IconGlyph, Icon } from "@/components/ui/icon";

import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

function RailBtn({
    label,
    icon,
    active,
}: {
    label: string;
    icon: IconGlyph;
    active?: boolean;
}) {
    return (
        <Tooltip content={label} side="right">
            <Button
                variant="ghost"
                size="icon"
                className={cn(
                    "size-10",
                    active && "bg-panel-active text-text-primary",
                )}
                aria-label={label}
                aria-pressed={active}
            >
                <Icon icon={icon} />
            </Button>
        </Tooltip>
    );
}

const TOP_TOOLS: { label: string; icon: IconGlyph; active?: boolean }[] = [
    { label: "Add", icon: Plus },
    { label: "Pages", icon: FileText },
    { label: "Sections", icon: ListCheck, active: true },
    { label: "Theme", icon: Square },
    { label: "Apps", icon: Grid },
    { label: "Media", icon: Camera },
    { label: "Metaobjects", icon: Database },
    { label: "Navigation", icon: ListOrdered },
    { label: "Customers", icon: User },
    { label: "Products", icon: ShoppingBag },
    { label: "Discounts", icon: Tag },
    { label: "Analytics", icon: ChartLine },
];

const BOTTOM_TOOLS: { label: string; icon: IconGlyph }[] = [
    { label: "Settings", icon: Settings },
    { label: "Help", icon: CircleHelp },
    { label: "Theme check", icon: CircleCheck },
    { label: "Search", icon: Search },
    { label: "Themes", icon: Palette },
];

export function DesignToolRail() {
    return (
        <div className="flex h-full w-13 shrink-0 flex-col items-center overflow-y-auto border-r border-border bg-surface-3 py-1.5">
            <div className="flex flex-col items-center gap-0.5">
                {TOP_TOOLS.map((tool) => (
                    <RailBtn key={tool.label} {...tool} />
                ))}
            </div>
            <div className="mt-auto flex flex-col items-center gap-0.5 pt-2">
                {BOTTOM_TOOLS.map((tool) => (
                    <RailBtn key={tool.label} {...tool} />
                ))}
            </div>
        </div>
    );
}
