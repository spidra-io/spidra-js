import type { HttpClient } from "../lib/http.js";
import { poll, type PollOptions } from "../lib/poll.js";
import { SpidraJobError } from "../lib/errors.js";
import { resolveSchemaParam, type InferSchemaOutput, type SchemaInput } from "../lib/schema.js";
import type {
  ScrapeParams,
  ScrapeJobQueued,
  ScrapeJobResponse,
  ScrapeJobCompleted,
} from "../types/scrape.js";

/** How long the API holds a `wait: true` scrape before answering queued (SCRAPE_SYNC_WAIT_TIMEOUT_MS in the API). */
const API_WAIT_MS = 45_000;

export class ScrapeResource {
  constructor(private http: HttpClient) {}

  /** Submit a scrape job. Returns a jobId immediately. */
  async submit(params: ScrapeParams): Promise<ScrapeJobQueued> {
    return this.http.post<ScrapeJobQueued>("/scrape", await resolveSchemaParam(params));
  }

  /** Get the current status of a scrape job. */
  get<T = unknown>(jobId: string): Promise<ScrapeJobResponse<T>> {
    return this.http.get<ScrapeJobResponse<T>>(`/scrape/${jobId}`);
  }

  /**
   * Submit a scrape job and wait for it to complete.
   * Throws `SpidraJobError` if the job fails, and `SpidraTimeoutError` if
   * `options.timeout` is set and exceeded.
   *
   * Sends `wait: true`, so a scrape that finishes within the API's wait window (about 45 seconds) comes back
   * finished in this one call. A slower one comes back queued and is polled as before. `options.timeout` covers the
   * whole call; one shorter than the wait window skips the wait and polls.
   */
  async run<S extends SchemaInput = Record<string, unknown>>(
    params: ScrapeParams<S>,
    options?: PollOptions
  ): Promise<ScrapeJobCompleted<InferSchemaOutput<S>>> {
    const started = Date.now();
    const timeout = options?.timeout ?? null;
    const wait = timeout == null || timeout >= API_WAIT_MS;
    const submitted = await this.http.post<ScrapeJobQueued | ScrapeJobResponse<InferSchemaOutput<S>>>("/scrape", {
      ...(await resolveSchemaParam(params)),
      ...(wait ? { wait: true } : {}),
    });

    if (submitted.status === "completed") return submitted;
    if (submitted.status === "failed") {
      throw new SpidraJobError(submitted.error ?? "Scrape job failed", (submitted as { jobId?: string }).jobId ?? "", "failed");
    }

    const { jobId } = submitted as ScrapeJobQueued;
    // whatever the wait used comes off the timeout, so the whole call stays within it
    const remaining = timeout == null ? null : Math.max(1, timeout - (Date.now() - started));
    const result = await poll(() => this.get<InferSchemaOutput<S>>(jobId), { ...options, timeout: remaining }, jobId);

    if (result.status === "failed") {
      throw new SpidraJobError(result.error ?? "Scrape job failed", jobId, "failed");
    }

    return result as ScrapeJobCompleted<InferSchemaOutput<S>>;
  }
}
