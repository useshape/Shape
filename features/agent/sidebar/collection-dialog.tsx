"use client";

import { useMemo, useState } from "react";
import {
    Book,
    Bookmark,
    Bug,
    Bulb,
    Calendar,
    Camera,
    Cloud,
    Code,
    Flag,
    Flask,
    Gift,
    Globe,
    Heart,
    House,
    Key,
    Leaf,
    Mail,
    MusicNote,
    Plane,
    Planet,
    Robot,
    Rocket,
    Search,
    Shield,
    Sparkles,
    Star,
    Target,
    Trophy,
    Users,
    Wrench,
    Zap,
} from "@coolicons/react";
import type { IconComponent } from "@coolicons/react";
import {
    AlertDialog,
    AlertDialogBody,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import {
    CHAT_COLORS,
    CHAT_COLOR_HEX,
    COLLECTION_ICONS,
    createCollection,
    updateCollection,
    type ChatCollection,
    type ChatColor,
    type CollectionIcon,
} from "@/lib/sidebar/chat-list-meta";

const COLLECTION_GLYPH: Record<CollectionIcon, IconComponent> = {
    star: Star,
    flag: Flag,
    bookmark: Bookmark,
    rocket: Rocket,
    lightbulb: Bulb,
    beaker: Flask,
    code: Code,
    book: Book,
    heart: Heart,
    target: Target,
    home: House,
    people: Users,
    calendar: Calendar,
    camera: Camera,
    cloud: Cloud,
    globe: Globe,
    mail: Mail,
    shield: Shield,
    bug: Bug,
    gift: Gift,
    key: Key,
    trophy: Trophy,
    bot: Robot,
    sparkle: Sparkles,
    planet: Planet,
    flash: Zap,
    music: MusicNote,
    leaf: Leaf,
    wrench: Wrench,
    airplane: Plane,
};

export function CollectionDialog({
    chatIds,
    existing,
    onClose,
}: {
    chatIds: string[];
    existing?: ChatCollection | null;
    onClose: () => void;
}) {
    const [step, setStep] = useState(0);
    const [name, setName] = useState(existing?.name ?? "");
    const [icon, setIcon] = useState<CollectionIcon>(existing?.icon ?? "star");
    const [color, setColor] = useState<ChatColor>(existing?.color ?? "blue");
    const [query, setQuery] = useState("");
    const icons = useMemo(() => {
        const needle = query.trim().toLowerCase();
        return COLLECTION_ICONS.filter((id) => !needle || id.includes(needle));
    }, [query]);

    const finish = () => {
        if (existing) {
            updateCollection(existing.id, { name: name.trim() || existing.name, icon, color });
        } else if (chatIds.length > 0) {
            createCollection({ name: name.trim() || "Collection", icon, color, chatIds });
        }
        onClose();
    };

    return (
        <AlertDialog open onOpenChange={(next) => { if (!next) onClose(); }}>
            <AlertDialogContent sizeClassName="max-w-md">
                <AlertDialogHeader>
                    <AlertDialogTitle>
                        {step === 0 ? "Name the collection" : step === 1 ? "Choose an icon" : "Choose a color"}
                    </AlertDialogTitle>
                </AlertDialogHeader>
                <AlertDialogBody>
                {step === 0 ? (
                    <input
                        autoFocus
                        value={name}
                        placeholder="Collection name"
                        onChange={(event) => setName(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") setStep(1);
                        }}
                        className="h-9 bg-transparent px-2 text-sm text-text-primary outline-none ring-1 ring-border"
                    />
                ) : null}
                {step === 1 ? (
                    <>
                        <div className="flex items-center gap-2 px-2 ring-1 ring-border">
                            <Search size={14} className="text-text-muted" />
                            <input
                                autoFocus
                                value={query}
                                placeholder="Search icons"
                                onChange={(event) => setQuery(event.target.value)}
                                className="h-9 min-w-0 flex-1 bg-transparent text-sm text-text-primary outline-none"
                            />
                        </div>
                        <div className="grid max-h-52 grid-cols-6 gap-1 overflow-y-auto">
                            {icons.map((id) => {
                                const Glyph = COLLECTION_GLYPH[id];
                                return (
                                <button
                                    key={id}
                                    type="button"
                                    aria-label={id}
                                    aria-pressed={icon === id}
                                    onClick={() => setIcon(id)}
                                    className={cn(
                                        "flex h-9 items-center justify-center rounded-md hover:bg-panel-hover",
                                        icon === id && "bg-panel-active",
                                    )}
                                >
                                    <Glyph size={16} style={{ color: CHAT_COLOR_HEX[color] }} />
                                </button>
                                );
                            })}
                        </div>
                    </>
                ) : null}
                {step === 2 ? (
                    <div className="flex flex-wrap gap-2 py-2">
                        {CHAT_COLORS.map((entry) => (
                            <button
                                key={entry}
                                type="button"
                                aria-label={entry}
                                aria-pressed={color === entry}
                                onClick={() => setColor(entry)}
                                className={cn(
                                    "size-7 rounded-full",
                                    color === entry && "ring-2 ring-text-primary ring-offset-2 ring-offset-surface-2",
                                )}
                                style={{ background: CHAT_COLOR_HEX[entry] }}
                            />
                        ))}
                    </div>
                ) : null}
                </AlertDialogBody>
                <AlertDialogFooter>
                    {step === 0 ? (
                        <AlertDialogCancel onClick={onClose}>Cancel</AlertDialogCancel>
                    ) : (
                        <button
                            type="button"
                            onClick={() => setStep((value) => value - 1)}
                            className="inline-flex h-9 items-center justify-center rounded-md bg-surface-3 px-4 text-sm text-text-primary hover:bg-white/10"
                        >
                            Back
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => (step === 2 ? finish() : setStep((value) => value + 1))}
                        className="inline-flex h-9 items-center justify-center rounded-md bg-white px-4 text-sm font-medium text-black hover:bg-white/90"
                    >
                        {step === 2 ? (existing ? "Save" : "Create") : "Next"}
                    </button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
