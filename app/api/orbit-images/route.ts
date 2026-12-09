const AESTHETIC = [
    "minimal architecture interior photograph",
    "soft daylight landscape photograph",
    "editorial still life photograph",
    "quiet concrete glass photograph",
    "abstract paper texture photograph",
];

function httpsImage(value: unknown): string | null {
    if (typeof value !== "string" || !value.startsWith("https://")) return null;
    return value;
}

async function pageOf(query: string, page: number): Promise<string[]> {
    const url = new URL("https://api.openverse.org/v1/images/");
    url.searchParams.set("q", query);
    url.searchParams.set("page_size", "20");
    url.searchParams.set("page", String(page));
    url.searchParams.set("mature", "false");
    url.searchParams.set("extension", "jpg");
    const response = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "ShapeDesktop/1.0 (orbit photos)" },
        cache: "no-store",
    });
    if (!response.ok) return [];
    const data = (await response.json()) as { results?: { thumbnail?: string; url?: string }[] };
    return (data.results ?? [])
        .map((item) => httpsImage(item.thumbnail) || httpsImage(item.url))
        .filter((item): item is string => Boolean(item));
}

export async function GET(request: Request) {
    const params = new URL(request.url).searchParams;
    const typed = params.get("q")?.trim().slice(0, 80) || "";
    const query = typed || AESTHETIC[Math.floor(Math.random() * AESTHETIC.length)] || AESTHETIC[0];
    const page = Math.min(6, Math.max(1, Number(params.get("page")) || 1));
    const batches = await Promise.all([page, page + 1, page + 2].map((item) => pageOf(query, item).catch(() => [])));
    const urls = [...new Set(batches.flat())];
    return Response.json({ urls });
}
