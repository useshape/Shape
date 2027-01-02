"use client";

import {
    ArrowRight,
    Check,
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
import { updateSettingSection, useSettings } from "@/lib/settings";
import { LANGUAGES, translateFixed } from "@/lib/i18n/translations";
import { disableLocalTranslation } from "@/lib/i18n/local-translate";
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
    const { language } = useSettings().appearance;
    const t = (text: string) => translateFixed(text, language);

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
                    {t("Settings")}
                    <DropdownMenuShortcut>Ctrl+,</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger><Globe size={16} />{t("Language")}<span className="ml-auto text-text-muted">{LANGUAGES.find((item) => item.code === language)?.name ?? "English"}</span></DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="w-48">
                        {LANGUAGES.map((item) => <DropdownMenuItem key={item.code} onSelect={() => { if (item.code !== language) { disableLocalTranslation(); updateSettingSection("appearance", { language: item.code, translateDynamicText: false }); } }}>
                            <span className="flex-1">{item.name}</span>{item.code === language ? <Check size={16} /> : null}
                        </DropdownMenuItem>)}
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                        <CircleHelp size={16} />
                        {t("Help")}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                        <DropdownMenuItem onClick={() => void commands.openUrlExternal(HELP_LINKS.documentation)}>
                            {t("Documentation")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => void commands.openUrlExternal(HELP_LINKS.changelog)}>
                            {t("Changelog")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => void commands.openUrlExternal(HELP_LINKS.reportIssue)}>
                            {t("Report an issue")}
                        </DropdownMenuItem>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>

                {isFree ? (
                    <DropdownMenuItem onClick={() => void commands.openUrlExternal(pricingUrl())}>
                        <Sparkles size={16} />
                        {t("Upgrade plan")}
                    </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onClick={() => void commands.openUrlExternal(HELP_LINKS.download)}>
                    <ArrowRight size={16} />
                    {t("Get apps and extensions")}
                </DropdownMenuItem>

                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => window.dispatchEvent(new Event("shape-open-project-pick"))}>
                    {t("Open folder")}
                </DropdownMenuItem>
                {project_path ? (
                    <DropdownMenuItem onClick={() => void commands.revealPath(project_path)}>
                        {t("Reveal in Explorer")}
                    </DropdownMenuItem>
                ) : null}

                {shapeAuth.loggedIn ? (
                    <DropdownMenuItem onClick={() => void logoutShape()}>
                        <LogOut size={16} />
                        {t("Log out")}
                    </DropdownMenuItem>
                ) : (
                    <DropdownMenuItem onClick={() => requestShapeLogin()}>
                        {t("Sign in")}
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
    showName = false,
    avatarSize = 20,
}: {
    className?: string;
    side?: "top" | "bottom";
    align?: "start" | "end";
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
                    "flex items-center gap-2 rounded-md px-1.5 py-0.5 text-left hover:bg-panel-hover",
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
