/** Licensed search API adapter. Results are leads only, never evidence on their own. */
import { serverConfig } from "../config";

export interface SearchResult { url: string; title: string; snippet: string }

export interface SearchProvider {
  readonly name: string;
  search(query: string, opts?: { count?: number }): Promise<SearchResult[]>;
}

export class BraveSearch implements SearchProvider {
  readonly name = "brave";
  constructor(private apiKey: string) {}
  async search(query: string, opts: { count?: number } = {}): Promise<SearchResult[]> {
    const u = new URL("https://api.search.brave.com/res/v1/web/search");
    u.searchParams.set("q", query.slice(0, 380));
    u.searchParams.set("count", String(opts.count ?? 8));
    u.searchParams.set("safesearch", "strict");
    const res = await fetch(u, { headers: { accept: "application/json", "x-subscription-token": this.apiKey }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Search failed (${res.status})`);
    const data = (await res.json()) as { web?: { results?: { url: string; title: string; description?: string }[] } };
    return (data.web?.results ?? []).map((r) => ({ url: r.url, title: r.title, snippet: (r.description ?? "").replace(/<[^>]+>/g, "") }));
  }
}

export function getSearchProvider(): SearchProvider | null {
  const cfg = serverConfig().search;
  if (cfg.provider === "brave" && cfg.apiKey) return new BraveSearch(cfg.apiKey);
  return null;
}
