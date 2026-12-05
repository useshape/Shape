"use client";

import { Favicon } from "@/components/ui/favicon";
import { hostnameOf } from "@/lib/ui/favicon";
import { ActionLine, splitActionLabel } from "./action-line";
import { DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown";
import { commands } from "@/lib/backend";
import { condenseSearchQueries, searchesAreAlike } from "./workflow";
import type { WebSearchResultItem } from "../md/renderer";
type WebSearchResult = WebSearchResultItem;

export function parseWebSearchHits(content: string): WebSearchResult[] {
    const results: WebSearchResult[] = [];
    for (const part of content.split("---").filter(Boolean)) {
        const titleMatch = part.match(/### (.*)/);
        const urlMatch = part.match(/URL:\s*(.*)/);
        const text = part.replace(/### .*/, "").replace(/URL:.*/, "").trim();
        if (titleMatch || urlMatch) {
            results.push({
                title: titleMatch ? titleMatch[1].trim() : "Result",
                url: urlMatch ? urlMatch[1].trim() : "",
                snippet: text,
            });
        }
    }
    return results;
}

type Brand = {
    id: string;
    label: string;
    slug: string;
    color: string;
    invert?: boolean;
    posts?: boolean;
    test: RegExp;
};

const BRANDS: Brand[] = [
    { id: "reddit", label: "Reddit", slug: "reddit", color: "FF4500", posts: true, test: /(^|\.)reddit\.com|\breddit\b/i },
    { id: "x", label: "X", slug: "x", color: "000000", invert: true, posts: true, test: /(^|\.)(x|twitter)\.com|\bx\b|\btwitter\b/i },
    { id: "github", label: "GitHub", slug: "github", color: "181717", invert: true, test: /(^|\.)github\.com|\bgithub\b/i },
    { id: "linkedin", label: "LinkedIn", slug: "linkedin", color: "0A66C2", test: /(^|\.)linkedin\.com|\blinkedin\b/i },
    { id: "figma", label: "Figma", slug: "figma", color: "F24E1E", test: /(^|\.)figma\.com|\bfigma\b/i },
    { id: "notion", label: "Notion", slug: "notion", color: "000000", invert: true, test: /(^|\.)notion\.(so|com)|\bnotion\b/i },
    { id: "youtube", label: "YouTube", slug: "youtube", color: "FF0000", test: /(^|\.)(youtube\.com|youtu\.be)|\byoutube\b/i },
    { id: "stackoverflow", label: "Stack Overflow", slug: "stackoverflow", color: "F58025", test: /(^|\.)stackoverflow\.com/i },
    { id: "wikipedia", label: "Wikipedia", slug: "wikipedia", color: "000000", invert: true, test: /(^|\.)wikipedia\.org/i },
    { id: "hackernews", label: "Hacker News", slug: "ycombinator", color: "FF6600", posts: true, test: /(^|\.)news\.ycombinator\.com|\bhacker news\b/i },
];

function brandFromText(text: string): Brand | null {
    const value = text.trim();
    if (!value) return null;
    return BRANDS.find((brand) => brand.test.test(value)) ?? null;
}

function brandForStep(query: string, sources: WebSearchResult[]): Brand | null {
    const hosts = sources.map((source) => hostnameOf(source.url)).filter(Boolean);
    if (hosts.length > 0) {
        const matched = hosts.map((host) => brandFromText(host));
        const first = matched[0];
        if (first && matched.every((brand) => brand?.id === first.id)) return first;
        return null;
    }
    return brandFromText(query);
}

export type TrailBlock = {
    type: string;
    query?: string;
    content?: string;
    visitUrl?: string;
    visitHost?: string;
    visitTitle?: string;
};

type OpenedPage = { title: string; url: string };

type TrailStep = {
    kind: "search" | "visit";
    query: string;
    brand: Brand | null;
    sources: WebSearchResult[];
    pages: OpenedPage[];
};

function decodeEntities(value: string): string {
    return value
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
}

function stepQuery(block: TrailBlock): string {
    if (block.type === "web_search") return (block.query || block.content || "").trim();
    return (block.query || "").trim();
}

export function buildTrailSteps(blocks: TrailBlock[]): TrailStep[] {
    const steps: TrailStep[] = [];
    for (const block of blocks) {
        if (block.type === "web_visit") {
            const query = decodeEntities((block.visitTitle || block.visitHost || "page").trim());
            const url = (block.visitUrl || (block.visitHost ? `https://${block.visitHost}` : "")).trim();
            steps.push({
                kind: "visit",
                query,
                brand: brandFromText(block.visitHost || url || query),
                sources: [],
                pages: [{ title: query, url }],
            });
            continue;
        }
        if (block.type === "web_search") {
            const query = stepQuery(block);
            if (!query) continue;
            steps.push({ kind: "search", query, brand: null, sources: [], pages: [] });
            continue;
        }
        if (block.type === "web_result") {
            const hits = parseWebSearchHits(block.content || "");
            const query = stepQuery(block);
            const prev = [...steps].reverse().find((step) => step.kind === "search" && (!query || step.query === query));
            if (prev) {
                const seen = new Set(prev.sources.map((hit) => hit.url || hit.title));
                for (const hit of hits) {
                    const key = hit.url || hit.title;
                    if (!key || seen.has(key)) continue;
                    seen.add(key);
                    prev.sources.push(hit);
                }
                continue;
            }
            if (query || hits.length > 0) {
                steps.push({ kind: "search", query, brand: null, sources: hits, pages: [] });
            }
        }
    }
    for (const step of steps) {
        if (step.kind === "search") step.brand = brandForStep(step.query, step.sources);
    }
    return steps;
}

function resultMeta(step: TrailStep): string | null {
    const count = step.sources.length;
    if (count === 0) return null;
    const noun = step.brand?.posts ? (count === 1 ? "post" : "posts") : (count === 1 ? "result" : "results");
    return `${count} ${noun}`;
}

function condenseTrailSteps(steps: TrailStep[]): TrailStep[] {
    const out: TrailStep[] = [];
    let run: TrailStep[] = [];
    let visits: TrailStep[] = [];
    const flush = () => {
        if (run.length === 0) return;
        const first = run[0]!;
        const label = condenseSearchQueries(run.map((step) => step.query))[0]?.label;
        out.push({
            ...first,
            query: label || first.query,
            sources: run.flatMap((step) => step.sources),
        });
        run = [];
    };
    const flushVisits = () => {
        if (visits.length === 0) return;
        if (visits.length === 1) {
            out.push(visits[0]!);
        } else {
            const pages = visits.flatMap((step) => step.pages);
            out.push({
                kind: "visit",
                query: `${pages.length} pages`,
                brand: null,
                sources: [],
                pages,
            });
        }
        visits = [];
    };
    for (const step of steps) {
        if (step.kind === "visit") {
            flush();
            visits.push(step);
            continue;
        }
        flushVisits();
        const prev = run[run.length - 1];
        const sameBrand = !prev || (prev.brand?.id ?? "") === (step.brand?.id ?? "");
        if (prev && sameBrand && searchesAreAlike(prev.query, step.query)) {
            run.push(step);
            continue;
        }
        flush();
        run.push(step);
    }
    flush();
    flushVisits();
    return out;
}

function OpenedRow({ step }: { step: TrailStep }) {
    const pages = step.pages.filter((page) => page.title || page.url);
    const many = pages.length > 1;
    const urls = pages.map((page) => page.url).filter(Boolean);
    const one = pages[0];
    return (
        <ActionLine
            action="Opened"
            detail={many ? `${pages.length} pages` : one?.title || step.query}
            favicons={urls}
            markTotal={pages.length}
            marksFirst
            menu={
                many ? (
                    <DropdownMenuContent align="start" sideOffset={6} className="min-w-56 max-w-80">
                        {pages.map((page, index) => (
                            <DropdownMenuItem
                                key={`${page.url}-${index}`}
                                title={page.title || page.url}
                                onSelect={() => {
                                    if (page.url) void commands.openUrlExternal(page.url);
                                }}
                            >
                                <span className="inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-full">
                                    <Favicon url={page.url || page.title} size={12} />
                                </span>
                                <span className="min-w-0 truncate">{page.title || page.url}</span>
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                ) : undefined
            }
            onClick={!many && one?.url ? () => void commands.openUrlExternal(one.url) : undefined}
        />
    );
}

function SearchStepRow({ step }: { step: TrailStep }) {
    const meta = resultMeta(step);
    const verb = step.brand ? `Searched ${step.brand.label} for` : "Searched";
    const sentence = step.query ? `${verb} ${step.query}` : verb;
    const parts = splitActionLabel(sentence);
    return (
        <ActionLine
            action={parts.action}
            detail={parts.detail}
            extra={meta ? <span className="shrink-0 text-text-muted">{meta}</span> : undefined}
        />
    );
}

function TrailStepRow({ step }: { step: TrailStep }) {
    if (step.kind === "visit") return <OpenedRow step={step} />;
    return <SearchStepRow step={step} />;
}

/** Research trail: each query is a step, and a step with hits branches once into Sources. */
export function WebSearchTrail({
    blocks,
    isActive,
}: {
    blocks: TrailBlock[];
    isActive?: boolean;
}) {
    const steps = condenseTrailSteps(buildTrailSteps(blocks));

    if (steps.length === 0) {
        if (!isActive) return null;
        return <ActionLine action="Searching" />;
    }

    return (
        <>
            {steps.map((step, index) => (
                <TrailStepRow key={`${step.kind}-${step.query}-${index}`} step={step} />
            ))}
        </>
    );
}

export function WebSearchBlock({
    query,
    results,
    isActive,
}: {
    query?: string;
    results: WebSearchResult[];
    isActive?: boolean;
    searches?: number;
}) {
    const hits = results
        .map((result) => `### ${result.title}\nURL: ${result.url}\n${result.snippet}`)
        .join("\n---\n");
    return (
        <WebSearchTrail
            isActive={isActive}
            blocks={[
                { type: "web_search", query: query || "", content: query || "" },
                ...(hits ? [{ type: "web_result", query: query || "", content: hits }] : []),
            ]}
        />
    );
}
