/** Openverse search used by the empty-state orbit. The desktop export has no API route. */

export function openverseImageSearchUrl(query: string, page: number): string {
    const url = new URL("https://api.openverse.org/v1/images/");
    url.searchParams.set("q", query);
    url.searchParams.set("page_size", "20");
    url.searchParams.set("page", String(page));
    url.searchParams.set("mature", "false");
    url.searchParams.set("extension", "jpg");
    return url.toString();
}

export function httpsImageUrls(results: Array<{ thumbnail?: unknown; url?: unknown }>): string[] {
    return results
        .map((item) => {
            const thumbnail = typeof item.thumbnail === "string" && item.thumbnail.startsWith("https://") ? item.thumbnail : null;
            const full = typeof item.url === "string" && item.url.startsWith("https://") ? item.url : null;
            return thumbnail || full;
        })
        .filter((item): item is string => Boolean(item));
}

export async function fetchOrbitImages(
    query: string,
    page: number,
    signal?: AbortSignal,
): Promise<string[]> {
    const pages = [page];
    const batches = await Promise.all(
        pages.map(async (item) => {
            try {
                const response = await fetch(openverseImageSearchUrl(query, item), {
                    headers: { Accept: "application/json" },
                    signal,
                });
                if (!response.ok) return [];
                const data = (await response.json()) as { results?: { thumbnail?: unknown; url?: unknown }[] };
                return httpsImageUrls(data.results ?? []);
            } catch {
                return [];
            }
        }),
    );
    return [...new Set(batches.flat())];
}
