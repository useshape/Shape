"use client";

import {
    ArrowRight,
    ChevronDown,
    CircleHelp,
    Globe,
    LogOut,
    Settings,
    Sparkles,
} from "@coolicons/react";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { logoutShape, useShapeAuth } from "@/lib/cloud/store";
import { requestShapeLogin } from "@/features/agent/workbench/ui/login-prompt-dialog";
import { useGitHubAuth } from "@/lib/github/store";
import { SHAPE_API_BASE } from "@/lib/cloud/api";
import { commands, useProjectState } from "@/lib/backend";
import { HELP_LINKS } from "@/lib/errors/help-links";
import { openSettingsWindow } from "@/lib/window/open-settings";
import {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from "@/components/ui/dropdown";

function pricingUrl() {
    return `${SHAPE_API_BASE}/pricing`;
}

export function ProfileAvatar({
    gitAvatarUrl,
    shapeImageUrl,
    shapeUserId,
    offline,
    name,
    size = 28,
}: {
    gitAvatarUrl: string | null;
    /** Clerk photo from the signed-in Shape account. Wins over GitHub. */
    shapeImageUrl?: string | null;
    shapeUserId: string | null;
    offline: boolean;
    name: string;
    size?: number;
}) {
    const [failed, setFailed] = useState(false);
    const shapeSrc = shapeUserId && !offline ? `${SHAPE_API_BASE}/api/avatar/${shapeUserId}` : null;
    const imageSrc = shapeImageUrl || gitAvatarUrl || shapeSrc;

    if (!imageSrc || failed) {
        const letter = (name.trim()[0] || "?").toUpperCase();
        return (
            <span
                className="flex shrink-0 items-center justify-center rounded-full bg-[#c45c4a] text-[11px] font-medium text-white"
                style={{ width: size, height: size }}
                aria-hidden
            >
                {letter}
            </span>
        );
    }

    return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
            src={imageSrc}
            alt={name}
            width={size}
            height={size}
            className="shrink-0 rounded-full object-cover"
            style={{ width: size, height: size }}
            onError={() => setFailed(true)}
        />
    );
}

export function AccountMenu({
    children,
    side = "bottom",
    align = "start",
}: {
    children: ReactNode;
    side?: "top" | "bottom";
    align?: "start" | "end";
}) {
    const shapeAuth = useShapeAuth();
    const githubAuth = useGitHubAuth();
    const { project_path } = useProjectState();

    const displayName =
        (shapeAuth.name && !/^n\/?a$/i.test(shapeAuth.name.trim()) ? shapeAuth.name.trim() : null)
        ?? (githubAuth.loggedIn && githubAuth.username ? githubAuth.username : null)
        ?? "Sign in";
    const email = shapeAuth.email || displayName;
    const isFree = shapeAuth.loggedIn && !shapeAuth.offline && shapeAuth.tier === "free";

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
            <DropdownMenuContent align={align} side={side} className="w-72 p-1.5">
                <div className="truncate px-2 py-1.5 text-sm text-text-muted">{email}</div>

                <DropdownMenuItem onClick={() => void openSettingsWindow()}>
                    <Settings size={16} />
                    Settings
                    <DropdownMenuShortcut>Ctrl+,</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem disabled>
                    <Globe size={16} />
                    Language
                    <span className="ml-auto text-text-muted">English</span>
                </DropdownMenuItem>
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                        <CircleHelp size={16} />
                        Help
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                        <DropdownMenuItem onClick={() => void commands.openUrlExternal(HELP_LINKS.documentation)}>
                            Documentation
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => void commands.openUrlExternal(HELP_LINKS.changelog)}>
                            Changelog
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => void commands.openUrlExternal(HELP_LINKS.reportIssue)}>
                            Report an issue
                        </DropdownMenuItem>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>

                {isFree ? (
                    <DropdownMenuItem onClick={() => void commands.openUrlExternal(pricingUrl())}>
                        <Sparkles size={16} />
                        Upgrade plan
                    </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onClick={() => void commands.openUrlExternal(HELP_LINKS.download)}>
                    <ArrowRight size={16} />
                    Get apps and extensions
                </DropdownMenuItem>

                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => window.dispatchEvent(new Event("shape-open-project-pick"))}>
                    Open folder
                </DropdownMenuItem>
                {project_path ? (
                    <DropdownMenuItem onClick={() => void commands.revealPath(project_path)}>
                        Reveal in Explorer
                    </DropdownMenuItem>
                ) : null}

                {shapeAuth.loggedIn ? (
                    <DropdownMenuItem onClick={() => void logoutShape()}>
                        <LogOut size={16} />
                        Log out
                    </DropdownMenuItem>
                ) : (
                    <DropdownMenuItem onClick={() => requestShapeLogin()}>
                        Sign in
                    </DropdownMenuItem>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

export function AccountMenuButton({
    className,
    side = "bottom",
    align = "start",
    chevron = true,
    showName = false,
    avatarSize = 20,
}: {
    className?: string;
    side?: "top" | "bottom";
    align?: "start" | "end";
    chevron?: boolean;
    showName?: boolean;
    avatarSize?: number;
}) {
    const shapeAuth = useShapeAuth();
    const githubAuth = useGitHubAuth();
    const displayName =
        (shapeAuth.name && !/^n\/?a$/i.test(shapeAuth.name.trim()) ? shapeAuth.name.trim() : null)
        ?? (githubAuth.loggedIn && githubAuth.username ? githubAuth.username : null)
        ?? "Sign in";
    const isFree = shapeAuth.loggedIn && !shapeAuth.offline && shapeAuth.tier === "free";

    return (
        <AccountMenu side={side} align={align}>
            <button
                type="button"
                aria-label="Account"
                className={cn(
                    "flex items-center rounded-md py-0.5 text-left hover:bg-panel-hover",
                    chevron ? "gap-2 px-1" : "gap-2 px-1.5",
                    className,
                )}
            >
                <ProfileAvatar
                    shapeImageUrl={shapeAuth.imageUrl}
                    gitAvatarUrl={githubAuth.loggedIn ? githubAuth.avatarUrl : null}
                    shapeUserId={shapeAuth.userId}
                    offline={Boolean(shapeAuth.offline)}
                    name={displayName}
                    size={avatarSize}
                />
                {showName ? (
                    <span className="min-w-0 flex-1 truncate text-sm text-text-primary">
                        {displayName}
                        {isFree ? <span className="text-text-muted"> · Free</span> : null}
                    </span>
                ) : null}
                {chevron || showName ? (
                    <ChevronDown size={14} className="shrink-0 text-text-muted" />
                ) : null}
            </button>
        </AccountMenu>
    );
}

export function UpgradeToPlusButton({ className }: { className?: string }) {
    const shapeAuth = useShapeAuth();
    if (!shapeAuth.loggedIn || shapeAuth.offline || shapeAuth.tier !== "free") return null;
    return (
        <button
            type="button"
            className={cn(
                "flex h-10 w-full items-center justify-center rounded-full bg-purple-600/10 text-sm text-purple-400/60 hover:bg-purple-600/20",
                className,
            )}
            onClick={() => void commands.openUrlExternal(pricingUrl())}
        >
            Upgrade to plus
        </button>
    );
}
