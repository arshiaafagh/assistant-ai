import "server-only";

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { put } from "@vercel/blob";
import {
  deleteGeneratedFilesByIds,
  getDistinctUserIdsWithGeneratedFiles,
  getExpiredGeneratedFiles,
  insertGeneratedFile,
} from "@/lib/db/queries";
import { CODE_EXECUTION_LIMITS, GENERATED_CODE_BLOB_PREFIX } from "./config";
import type { PythonExecutionResult } from "./python-runner";

export type StoredGeneratedFile = {
  id: string;
  filename: string;
  mediaType: string;
  size: number;
  downloadUrl: string;
  downloadPath: string;
};

const LOCAL_GENERATED_FILE_PREFIX = "local-generated-file:";
const LOCAL_GENERATED_FILES_DIR = ".generated-files";

function blobEnabled() {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    return false;
  }
  // Treat obvious placeholder values ("****", "changeme", etc.) the same as
  // "unconfigured" so local dev with a stub .env.local falls back to the
  // local file store instead of trying to call the Vercel Blob API with junk.
  return /^vercel_blob_(rw|r)_[A-Za-z0-9_-]+$/.test(token);
}

function safeSegment(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function resolveDownloadOrigin(): string | null {
  const explicit =
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.APP_URL ||
    process.env.NEXTAUTH_URL;
  if (explicit) {
    return explicit.replace(/\/+$/, "");
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL.replace(/\/+$/, "")}`;
  }
  if (process.env.NODE_ENV !== "production") {
    return "http://localhost:3000";
  }
  return null;
}

function buildDownloadUrls(rowId: string): {
  downloadPath: string;
  downloadUrl: string;
} {
  const downloadPath = `/api/files/${rowId}`;
  const origin = resolveDownloadOrigin();
  return {
    downloadPath,
    downloadUrl: origin ? `${origin}${downloadPath}` : downloadPath,
  };
}

function localBlobUrlForPath(relativePath: string) {
  return `${LOCAL_GENERATED_FILE_PREFIX}${relativePath}`;
}

export function resolveLocalGeneratedFilePath(blobUrl: string): string | null {
  if (!blobUrl.startsWith(LOCAL_GENERATED_FILE_PREFIX)) {
    return null;
  }

  const relativePath = blobUrl.slice(LOCAL_GENERATED_FILE_PREFIX.length);
  if (!relativePath) {
    return null;
  }

  const basePath = resolve(process.cwd(), LOCAL_GENERATED_FILES_DIR);
  const filePath = resolve(basePath, relativePath);
  const pathFromBase = relative(basePath, filePath);
  if (
    !pathFromBase ||
    pathFromBase.startsWith("..") ||
    isAbsolute(pathFromBase)
  ) {
    return null;
  }

  return filePath;
}

async function storeGeneratedFilesLocally({
  files,
  userId,
  chatId,
  runId,
}: {
  files: PythonExecutionResult["files"];
  userId: string;
  chatId?: string;
  runId: string;
}): Promise<StoredGeneratedFile[]> {
  const stored: StoredGeneratedFile[] = [];
  const userPrefix = safeSegment(userId);
  const runPrefix = safeSegment(runId);

  for (const file of files) {
    const relativePath = [
      userPrefix,
      runPrefix,
      safeSegment(file.filename),
    ].join("/");
    const filePath = resolve(
      process.cwd(),
      LOCAL_GENERATED_FILES_DIR,
      relativePath
    );
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, file.data);

    const row = await insertGeneratedFile({
      userId,
      chatId,
      runId,
      filename: file.filename,
      mediaType: file.mediaType,
      size: file.size,
      blobUrl: localBlobUrlForPath(relativePath),
    });

    const { downloadPath, downloadUrl } = buildDownloadUrls(row.id);
    stored.push({
      id: row.id,
      filename: file.filename,
      mediaType: file.mediaType,
      size: file.size,
      downloadUrl,
      downloadPath,
    });
  }

  return stored;
}

export async function storeGeneratedFiles({
  files,
  userId,
  chatId,
  runId,
}: {
  files: PythonExecutionResult["files"];
  userId: string;
  chatId?: string;
  runId: string;
}): Promise<StoredGeneratedFile[]> {
  if (!blobEnabled()) {
    if (process.env.NODE_ENV !== "production") {
      return storeGeneratedFilesLocally({ files, userId, chatId, runId });
    }

    return files.map((file) => {
      const id = crypto.randomUUID();
      return {
        id,
        filename: file.filename,
        mediaType: file.mediaType,
        size: file.size,
        downloadUrl: "",
        downloadPath: "",
      };
    });
  }

  const stored: StoredGeneratedFile[] = [];
  const userPrefix = `${GENERATED_CODE_BLOB_PREFIX}/${safeSegment(userId)}`;

  for (const file of files) {
    const pathname = `${userPrefix}/${safeSegment(runId)}/${safeSegment(file.filename)}`;
    const result = await put(pathname, file.data, {
      access: "public",
      contentType: file.mediaType,
    });

    const row = await insertGeneratedFile({
      userId,
      chatId,
      runId,
      filename: file.filename,
      mediaType: file.mediaType,
      size: file.size,
      blobUrl: result.url,
    });

    const { downloadPath, downloadUrl } = buildDownloadUrls(row.id);
    stored.push({
      id: row.id,
      filename: file.filename,
      mediaType: file.mediaType,
      size: file.size,
      downloadUrl,
      downloadPath,
    });
  }

  return stored;
}

export async function runRetentionForAllUsers(): Promise<{
  deletedRows: number;
  deletedBlobs: number;
}> {
  if (!blobEnabled()) {
    return { deletedRows: 0, deletedBlobs: 0 };
  }

  const { del } = await import("@vercel/blob");

  const userIds = await getDistinctUserIdsWithGeneratedFiles();
  let deletedRows = 0;
  let deletedBlobs = 0;

  for (const userId of userIds) {
    const expired = await getExpiredGeneratedFiles({
      userId,
      retentionDays: CODE_EXECUTION_LIMITS.retentionDays,
      retentionMaxFiles: CODE_EXECUTION_LIMITS.retentionMaxFilesPerUser,
    });

    if (expired.length === 0) {
      continue;
    }

    const blobUrls = expired.map((r) => r.blobUrl);
    await del(blobUrls).catch(() => undefined);

    const ids = expired.map((r) => r.id);
    await deleteGeneratedFilesByIds(ids);

    deletedBlobs += blobUrls.length;
    deletedRows += ids.length;
  }

  return { deletedRows, deletedBlobs };
}
