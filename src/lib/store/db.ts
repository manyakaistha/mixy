/**
 * IndexedDB persistence. Two stores:
 *   projects – one small JSON-able record per project (settings, metadata, timeline…)
 *   blobs    – every binary (video, source frames, scanned drawings, scan pages), keyed per project
 * Blobs are written once when produced; the project record is written debounced on every edit.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { BlobKind, BlobRow, ProjectRecord } from './types';

interface MixyDB extends DBSchema {
  projects: { key: string; value: ProjectRecord; indexes: { updatedAt: number } };
  blobs: { key: string; value: StoredBlobRow; indexes: { projectId: string; projectKind: [string, string] } };
}

/**
 * Binaries are stored as ArrayBuffer + MIME type, not as Blob objects: WebKit refuses Blobs in
 * IndexedDB in ephemeral/private sessions ("Error preparing Blob/File data to be stored in object
 * store"), while ArrayBuffers store in every engine. Rows written as `blob` by older builds still load.
 */
interface StoredBlobRow extends Omit<BlobRow, 'blob'> {
  bytes?: ArrayBuffer;
  type?: string;
  blob?: Blob;
}

const DB_NAME = 'mixy';
const DB_VERSION = 1;

let dbp: Promise<IDBPDatabase<MixyDB>> | null = null;

export function db(): Promise<IDBPDatabase<MixyDB>> {
  dbp ??= openDB<MixyDB>(DB_NAME, DB_VERSION, {
    upgrade(d) {
      const p = d.createObjectStore('projects', { keyPath: 'id' });
      p.createIndex('updatedAt', 'updatedAt');
      const b = d.createObjectStore('blobs', { keyPath: 'id' });
      b.createIndex('projectId', 'projectId');
      b.createIndex('projectKind', ['projectId', 'kind']);
    },
  });
  return dbp;
}

export const blobId = (projectId: string, kind: BlobKind, key: string | number) => `${projectId}/${kind}/${key}`;

export async function listProjects(): Promise<ProjectRecord[]> {
  const all = await (await db()).getAll('projects');
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getProject(id: string): Promise<ProjectRecord | undefined> {
  return (await db()).get('projects', id);
}

export async function putProject(p: ProjectRecord): Promise<void> {
  await (await db()).put('projects', p);
}

export async function deleteProject(id: string): Promise<void> {
  const d = await db();
  const tx = d.transaction(['projects', 'blobs'], 'readwrite');
  await tx.objectStore('projects').delete(id);
  const idx = tx.objectStore('blobs').index('projectId');
  for (let cur = await idx.openKeyCursor(id); cur; cur = await cur.continue()) {
    await tx.objectStore('blobs').delete(cur.primaryKey);
  }
  await tx.done;
}

export async function putBlobs(projectId: string, kind: BlobKind, items: { key: string | number; blob: Blob }[]): Promise<void> {
  if (!items.length) return;
  // Read the bytes BEFORE opening the transaction: awaiting inside it would let it auto-commit.
  const rows: StoredBlobRow[] = await Promise.all(
    items.map(async ({ key, blob }) => ({
      id: blobId(projectId, kind, key),
      projectId,
      kind,
      key: String(key),
      bytes: await blob.arrayBuffer(),
      type: blob.type,
    })),
  );
  const d = await db();
  const tx = d.transaction('blobs', 'readwrite');
  for (const row of rows) tx.store.put(row);
  await tx.done;
}

export async function deleteBlobs(projectId: string, kind: BlobKind, keys?: (string | number)[]): Promise<void> {
  const d = await db();
  const tx = d.transaction('blobs', 'readwrite');
  if (keys) {
    for (const k of keys) tx.store.delete(blobId(projectId, kind, k));
  } else {
    const idx = tx.store.index('projectKind');
    for (let cur = await idx.openKeyCursor([projectId, kind]); cur; cur = await cur.continue()) {
      tx.store.delete(cur.primaryKey);
    }
  }
  await tx.done;
}

export async function loadBlobs(projectId: string): Promise<BlobRow[]> {
  const rows = await (await db()).getAllFromIndex('blobs', 'projectId', projectId);
  return rows.map(({ bytes, type, blob, ...rest }) => ({ ...rest, blob: blob ?? new Blob([bytes ?? new ArrayBuffer(0)], { type: type ?? '' }) }));
}
