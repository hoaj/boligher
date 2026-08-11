import { sql } from "./db/pg";
import { GROUP_URLS, GROUP_NAMES } from "./config";

/**
 * Read models for /admin/indhentning. Groups come from config joined with
 * their latest outcome in ingest_state; run history comes from ingest_runs.
 * A state row whose URL left the config is still reported — that is the
 * orphaned-watermark trap from CLAUDE.md made visible.
 */

export type GroupStatus = {
  url: string;
  name: string;
  configured: boolean;
  lastRunAt: string | null;
  lastPostAt: string | null;
  status: string | null;
  postsSeen: number;
};

const nameFor = (url: string) =>
  GROUP_NAMES[url] ?? url.split("/").filter(Boolean).pop() ?? url;

export async function groupStatuses(): Promise<GroupStatus[]> {
  const rows = await sql<
    Array<{
      group_url: string;
      last_post_at: Date | null;
      last_run_at: Date | null;
      last_run_status: string | null;
      posts_seen: number;
    }>
  >`SELECT group_url, last_post_at, last_run_at, last_run_status, posts_seen FROM ingest_state`;

  const byUrl = new Map(rows.map((row) => [row.group_url, row]));
  const toStatus = (url: string, configured: boolean): GroupStatus => {
    const state = byUrl.get(url);
    return {
      url,
      name: nameFor(url),
      configured,
      lastRunAt: state?.last_run_at?.toISOString() ?? null,
      lastPostAt: state?.last_post_at?.toISOString() ?? null,
      status: state?.last_run_status ?? null,
      postsSeen: state?.posts_seen ?? 0,
    };
  };

  const out = GROUP_URLS.map((url) => toStatus(url, true));
  for (const url of byUrl.keys()) {
    if (!GROUP_URLS.includes(url)) out.push(toStatus(url, false));
  }
  return out;
}

export type IngestRun = {
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  newPosts: number;
  images: number;
  extracted: number;
  extractFailed: number;
  groupsOk: number;
  groupsFailed: number;
  error: string | null;
};

export async function ingestRuns(): Promise<IngestRun[]> {
  const rows = await sql<
    Array<{
      started_at: Date;
      finished_at: Date;
      ok: boolean;
      new_posts: number;
      images: number;
      extracted: number;
      extract_failed: number;
      groups_ok: number;
      groups_failed: number;
      error: string | null;
    }>
  >`
    SELECT started_at, finished_at, ok, new_posts, images, extracted,
           extract_failed, groups_ok, groups_failed, error
    FROM ingest_runs
    WHERE started_at > now() - interval '90 days'
    ORDER BY started_at`;

  return rows.map((row) => ({
    startedAt: row.started_at.toISOString(),
    finishedAt: row.finished_at.toISOString(),
    ok: row.ok,
    newPosts: row.new_posts,
    images: row.images,
    extracted: row.extracted,
    extractFailed: row.extract_failed,
    groupsOk: row.groups_ok,
    groupsFailed: row.groups_failed,
    error: row.error,
  }));
}
