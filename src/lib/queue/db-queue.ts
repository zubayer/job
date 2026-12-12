/**
 * Durable Postgres-backed queue (import_tasks). Claims use FOR UPDATE SKIP LOCKED in
 * a SQL function; crashed workers' tasks are reclaimed after a lease timeout.
 * Retries are bounded with exponential backoff and jitter; exhausted tasks go to
 * the 'dead' state (dead-letter) and appear in the admin inbox.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type TaskKind = "import" | "refresh" | "recheck";
export type TaskState = "queued" | "running" | "succeeded" | "needs_attention" | "failed" | "dead";
export type TaskStage = "queued" | "fetching" | "extracting" | "verifying" | "enriching" | "published" | "needs_attention" | "failed" | "done";

export interface ImportTask {
  id: string;
  kind: TaskKind;
  url: string;
  normalized_url: string;
  idempotency_key: string;
  job_id: string | null;
  state: TaskState;
  stage: TaskStage;
  attempts: number;
  max_attempts: number;
  run_after: string;
  failure_code: string | null;
  failure_message: string | null;
  notes: string[];
  metrics: Record<string, number>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface QueueProvider {
  enqueue(t: { kind: TaskKind; url: string; normalizedUrl: string; idempotencyKey: string; jobId?: string | null; createdBy?: string | null; runAfter?: Date }): Promise<{ task: ImportTask; existing: boolean }>;
  claim(workerId: string, limit: number): Promise<ImportTask[]>;
  setStage(id: string, stage: TaskStage): Promise<void>;
  complete(id: string, patch: Partial<Pick<ImportTask, "state" | "stage" | "job_id" | "failure_code" | "failure_message" | "notes" | "metrics">>): Promise<void>;
  retryLater(task: ImportTask, code: string, message: string): Promise<"retrying" | "dead">;
}

export function backoffMs(attempt: number): number {
  const base = Math.min(3600_000, 30_000 * 2 ** Math.max(0, attempt - 1));
  return base + Math.floor(Math.random() * 10_000);
}

export class DbQueue implements QueueProvider {
  constructor(private db: SupabaseClient) {}

  async enqueue(t: Parameters<QueueProvider["enqueue"]>[0]) {
    const row = {
      kind: t.kind, url: t.url, normalized_url: t.normalizedUrl, idempotency_key: t.idempotencyKey,
      job_id: t.jobId ?? null, created_by: t.createdBy ?? null, run_after: (t.runAfter ?? new Date()).toISOString(),
    };
    const { data, error } = await this.db.from("import_tasks").insert(row).select("*").single();
    if (!error) return { task: data as ImportTask, existing: false };
    if (error.code === "23505") {
      const { data: existing, error: e2 } = await this.db.from("import_tasks").select("*")
        .eq("idempotency_key", t.idempotencyKey).in("state", ["queued", "running"]).limit(1).maybeSingle();
      if (e2) throw e2;
      if (existing) return { task: existing as ImportTask, existing: true };
    }
    throw error;
  }

  async claim(workerId: string, limit: number) {
    const { data, error } = await this.db.rpc("claim_import_tasks", { p_worker: workerId, p_limit: limit });
    if (error) throw error;
    return (data ?? []) as ImportTask[];
  }

  async setStage(id: string, stage: TaskStage) {
    const { error } = await this.db.from("import_tasks").update({ stage, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) throw error;
  }

  async complete(id: string, patch: Parameters<QueueProvider["complete"]>[1]) {
    const { error } = await this.db.from("import_tasks").update({
      ...patch, locked_at: null, locked_by: null, updated_at: new Date().toISOString(), finished_at: new Date().toISOString(),
    }).eq("id", id);
    if (error) throw error;
  }

  async retryLater(task: ImportTask, code: string, message: string) {
    const dead = task.attempts >= task.max_attempts;
    const { error } = await this.db.from("import_tasks").update({
      state: dead ? "dead" : "queued",
      stage: dead ? "failed" : "queued",
      failure_code: code,
      failure_message: message.slice(0, 500),
      run_after: new Date(Date.now() + backoffMs(task.attempts)).toISOString(),
      locked_at: null, locked_by: null, updated_at: new Date().toISOString(),
      finished_at: dead ? new Date().toISOString() : null,
    }).eq("id", task.id);
    if (error) throw error;
    return dead ? "dead" : "retrying";
  }
}
