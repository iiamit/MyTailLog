import "server-only";
import { addAbortSignal } from "node:stream";
import { currentReaderExecution, isReaderDeadline, readerRemainingMs } from "@/lib/extraction/readerExecution";
import { aircraftStoragePath } from "./storagePath";
import { createServiceClient } from "@/lib/supabase/service";
import type { Bucket } from "@google-cloud/storage";

// ===========================================================================
// Blob storage abstraction — the ONE place that talks to a storage backend.
//
// `STORAGE_BACKEND=gcs` → Google Cloud Storage (consolidates onto GCP and lifts
// Supabase's egress/storage free-tier caps — see the image-egress history);
// anything else → Supabase Storage (the default, so this is a no-op until we
// flip the flag). Every server call site goes through here, so the cutover is a
// single env change.
//
// Byte I/O runs with SERVICE credentials, NOT the request's RLS client: GCS has
// no row-level security, so access is gated one layer up (the serving routes
// 404 on an RLS row miss; the write routes check can_edit). That's the same
// model GCS forces, applied uniformly to both backends. Server-only — never
// import from a client component.
// ===========================================================================

const BUCKET = process.env.LOGBOOK_STORAGE_BUCKET || "logbook-pages";
const BACKEND: "gcs" | "supabase" = process.env.STORAGE_BACKEND === "gcs" ? "gcs" : "supabase";

export type PutOpts = { contentType?: string; upsert?: boolean };
export type PutBody = Blob | Buffer | Uint8Array;

// Lazy so the Supabase path never loads the GCS SDK or needs GCP credentials.
let gcsBucket: Bucket | null = null;
async function bucket(): Promise<Bucket> {
  if (!gcsBucket) {
    const name = process.env.GCS_BUCKET;
    if (!name) throw new Error("STORAGE_BACKEND=gcs requires GCS_BUCKET to be set");
    const { Storage } = await import("@google-cloud/storage");
    // No key file: on Firebase App Hosting (Cloud Run) the runtime service
    // account supplies Application Default Credentials automatically.
    gcsBucket = new Storage({ interceptors_: [{ resolved: async (options) => {
      const reader = currentReaderExecution();
      if (reader) {
        reader.signal.throwIfAborted();
        options.signal = options.signal ? AbortSignal.any([options.signal, reader.signal]) : reader.signal;
        options.timeout = Math.max(1, Math.min(options.timeout ?? Infinity, readerRemainingMs()));
        options.retry = false;
      }
      return options;
    } }] }).bucket(name);
  }
  return gcsBucket;
}

let svc: ReturnType<typeof createServiceClient> | null = null;
const supa = () => (svc ??= createServiceClient());

async function toBuffer(body: PutBody): Promise<Buffer> {
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  return Buffer.from(await body.arrayBuffer());
}

/** Fetch a blob's bytes + content-type, or null if it's missing. */
export async function getBlob(
  path: string,
  aircraftId: string,
): Promise<{ data: Buffer; contentType: string } | null> {
  if (!aircraftStoragePath(path, aircraftId)) return null;
  if (BACKEND === "gcs") {
    try {
      const file = (await bucket()).file(path);
      const reader = currentReaderExecution();
      if (reader) {
        reader.signal.throwIfAborted();
        const stream = addAbortSignal(reader.signal, file.createReadStream());
        let contentType = "application/octet-stream";
        stream.on("response", (response: { headers: Headers }) => {
          const header = response.headers.get("content-type");
          if (typeof header === "string") contentType = header;
        });
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of stream) {
          bytes += chunk.length;
          // The upload routes cap reader sources at 30 MB or less. Bound
          // actual streamed bytes too, including decompression/legacy objects.
          if (bytes > 30 * 1024 * 1024) throw new Error("Reader source exceeds 30 MB");
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        return { data: Buffer.concat(chunks), contentType };
      }
      const [buf] = await file.download();
      const [meta] = await file.getMetadata();
      return { data: buf, contentType: meta.contentType || "application/octet-stream" };
    } catch (error) {
      if (isReaderDeadline(error)) throw error;
      return null;
    }
  }
  const { data, error } = await supa().storage.from(BUCKET).download(path);
  currentReaderExecution()?.signal.throwIfAborted();
  if (error || !data) return null;
  return {
    data: Buffer.from(await data.arrayBuffer()),
    contentType: data.type || "application/octet-stream",
  };
}

/**
 * A blob's size in bytes without downloading it, or null when it's missing.
 *
 * The scheduled backup sums these BEFORE building an archive: a 300-page
 * aircraft is ~600 MB and won't finish inside the cron's 300 s, so the sweep
 * needs to know the size to refuse it honestly rather than time out at 3am.
 * `page` has no size column in the DB (only `document` does), so this asks the
 * backend.
 */
export async function blobSize(path: string, aircraftId: string): Promise<number | null> {
  if (!aircraftStoragePath(path, aircraftId)) return null;
  if (BACKEND === "gcs") {
    try {
      const [meta] = await (await bucket()).file(path).getMetadata();
      const n = Number(meta.size);
      return Number.isFinite(n) ? n : null;
    } catch {
      return null;
    }
  }
  // Supabase Storage has no stat; list the containing folder filtered to the
  // one name. `search` is a prefix match, so confirm the exact name back.
  const slash = path.lastIndexOf("/");
  const dir = slash < 0 ? "" : path.slice(0, slash);
  const name = path.slice(slash + 1);
  const { data } = await supa().storage.from(BUCKET).list(dir, { search: name, limit: 100 });
  const hit = (data ?? []).find((f) => f.name === name);
  const size = (hit?.metadata as { size?: number } | undefined)?.size;
  return typeof size === "number" ? size : null;
}

/**
 * Store a blob. `upsert:false` fails if the key already exists (matches the
 * documents route). Returns `{ error }` rather than throwing so callers can do
 * orphan cleanup, mirroring the Supabase upload shape.
 */
export async function putBlob(
  path: string,
  body: PutBody,
  opts: PutOpts = {},
): Promise<{ error: string | null }> {
  const { contentType, upsert = true } = opts;
  if (BACKEND === "gcs") {
    try {
      const file = (await bucket()).file(path);
      await file.save(await toBuffer(body), {
        contentType, resumable: false,
        ...(!upsert ? { preconditionOpts: { ifGenerationMatch: 0 } } : {}),
      });
      return { error: null };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "Upload failed." };
    }
  }
  const { error } = await supa()
    .storage.from(BUCKET)
    .upload(path, body as Blob | Buffer, { contentType, upsert });
  return { error: error?.message ?? null };
}

/**
 * A URL the phone PUTs one file to, straight to storage (05 §7.2), so a large
 * page never passes through this server and the OS can upload it in the
 * background. Never overwrites: an existing object makes the PUT fail.
 */
export async function signedUploadUrl(
  path: string,
  contentType: string,
): Promise<{ url: string; headers: Record<string, string>; expiresAt: string } | { error: string }> {
  if (BACKEND === "gcs") {
    try {
      const expires = Date.now() + 60 * 60 * 1000;
      const [url] = await (await bucket()).file(path).getSignedUrl({
        version: "v4", action: "write", expires, contentType,
        extensionHeaders: { "x-goog-if-generation-match": "0" },
      });
      return { url, headers: { "content-type": contentType, "x-goog-if-generation-match": "0" }, expiresAt: new Date(expires).toISOString() };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "Could not prepare the upload." };
    }
  }
  const { data, error } = await supa().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { error: error?.message ?? "Could not prepare the upload." };
  // Supabase signed upload URLs last two hours.
  return { url: data.signedUrl, headers: { "content-type": contentType }, expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString() };
}

/** Best-effort delete of many blobs. Never throws (cleanup is non-critical). */
export async function removeBlobs(paths: string[], aircraftIds: string | readonly string[]): Promise<void> {
  const keys = paths.filter((path) => aircraftStoragePath(path, aircraftIds));
  if (!keys.length) return;
  if (BACKEND === "gcs") {
    const b = await bucket();
    await Promise.all(keys.map((p) => b.file(p).delete({ ignoreNotFound: true }).catch(() => {})));
    return;
  }
  // Supabase caps a remove() at ~100 keys per call.
  for (let i = 0; i < keys.length; i += 100) {
    await supa()
      .storage.from(BUCKET)
      .remove(keys.slice(i, i + 100));
  }
}

const AIRCRAFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Best-effort delete of EVERYTHING stored under `<aircraftId>/`, including
 * objects no row points at (an upload whose row never landed). Only for an
 * aircraft that has just been deleted. Never throws.
 */
export async function removeAircraftPrefix(aircraftId: string): Promise<void> {
  if (!AIRCRAFT_ID.test(aircraftId)) return;
  const prefix = `${aircraftId}/`;
  try {
    if (BACKEND === "gcs") {
      await (await bucket()).deleteFiles({ prefix, force: true });
      return;
    }
    // Supabase lists one folder level at a time: walk it, then remove in chunks.
    const keys: string[] = [];
    const dirs = [aircraftId];
    while (dirs.length) {
      const dir = dirs.pop()!;
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supa().storage.from(BUCKET).list(dir, { limit: 1000, offset });
        if (error || !data?.length) break;
        for (const item of data) {
          const path = `${dir}/${item.name}`;
          if (item.id == null) dirs.push(path); // a folder
          else keys.push(path);
        }
        if (data.length < 1000) break;
      }
    }
    await removeBlobs(keys, aircraftId);
  } catch {
    // Cleanup is non-critical; the rows that granted access are already gone.
  }
}

/**
 * Exercise the GCS path end-to-end (write → read → delete a temp object) using
 * the RUNTIME credentials, regardless of the active STORAGE_BACKEND. Lets an
 * admin confirm the deployed service account can actually reach the bucket
 * BEFORE flipping the cutover — a blind flip would 403 every image otherwise.
 */
export async function gcsHealthcheck(): Promise<{
  configured: boolean;
  ok: boolean;
  steps: string[];
  error?: string;
}> {
  const steps: string[] = [];
  if (!process.env.GCS_BUCKET) return { configured: false, ok: false, steps, error: "GCS_BUCKET is not set" };
  try {
    const file = (await bucket()).file(`_healthcheck/${new Date().toISOString()}-${process.pid}.txt`);
    await file.save(Buffer.from("ok"), { contentType: "text/plain", resumable: false });
    steps.push("write");
    const [buf] = await file.download();
    steps.push(`read:${buf.toString()}`);
    await file.delete({ ignoreNotFound: true });
    steps.push("delete");
    return { configured: true, ok: true, steps };
  } catch (e) {
    return { configured: true, ok: false, steps, error: e instanceof Error ? e.message : String(e) };
  }
}
