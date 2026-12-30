import type { Octokit } from "@octokit/rest";
import type { OctokitResponse } from "@octokit/types";

export interface EtagEntry {
  etag: string;
  data: unknown;

  link?: string;
}

export const SKIP_ETAG_CACHE_HEADER = "x-skip-etag-cache";

export class EtagCache {
  #store = new Map<string, EtagEntry>();
  #hits = 0;
  #misses = 0;
  #noEtagResponses = 0;

  size(): number {
    return this.#store.size;
  }

  get(key: string): EtagEntry | undefined {
    return this.#store.get(key);
  }

  set(key: string, entry: EtagEntry): void {
    this.#store.set(key, entry);
  }

  hits(): number {
    return this.#hits;
  }

  misses(): number {
    return this.#misses;
  }

  noEtagResponses(): number {
    return this.#noEtagResponses;
  }

  recordHit(): void {
    this.#hits++;
  }

  recordMiss(): void {
    this.#misses++;
  }

  recordNoEtag(): void {
    this.#noEtagResponses++;
  }

  static keyFor(
    options: Record<string, unknown> & { url?: string; method?: string },
  ): string {
    const method = String(options.method ?? "GET").toUpperCase();
    const url = String(options.url ?? "");
    const skip = new Set([
      "method",
      "url",
      "headers",
      "request",
      "mediaType",
      "baseUrl",
    ]);
    const params: Record<string, unknown> = {};
    for (const key of Object.keys(options).sort()) {
      if (!skip.has(key)) params[key] = options[key];
    }
    return `${method} ${url} ${JSON.stringify(params)}`;
  }
}

export function installEtagHook(octokit: Octokit, cache: EtagCache): void {
  octokit.hook.wrap("request", async (request, options) => {
    const method = String(options.method ?? "GET").toUpperCase();
    if (method !== "GET") {
      return request(options);
    }

    let skipCache = false;
    if (
      options.headers &&
      SKIP_ETAG_CACHE_HEADER in (options.headers as Record<string, unknown>)
    ) {
      const stripped = { ...options.headers } as Record<string, unknown>;
      delete stripped[SKIP_ETAG_CACHE_HEADER];
      options.headers = stripped as typeof options.headers;
      skipCache = true;
    }

    const key = EtagCache.keyFor(options as Record<string, unknown>);
    const cached = skipCache ? undefined : cache.get(key);

    if (cached?.etag) {
      options.headers = {
        ...options.headers,
        "if-none-match": cached.etag,
      } as typeof options.headers;
    }

    try {
      const response = (await request(options)) as OctokitResponse<unknown>;

      const etag = response.headers.etag;
      if (typeof etag === "string") {
        const link =
          typeof response.headers.link === "string"
            ? response.headers.link
            : undefined;
        cache.set(key, { etag, data: response.data, link });
      } else {
        cache.recordNoEtag();
      }
      cache.recordMiss();
      return response;
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 304 && cached) {
        const synthHeaders: Record<string, string> = {};
        if (cached.link) synthHeaders.link = cached.link;
        cache.recordHit();

        return {
          status: 200,
          url: String(options.url ?? ""),
          headers: synthHeaders,
          data: cached.data,
        } as OctokitResponse<unknown>;
      }
      throw err;
    }
  });
}
