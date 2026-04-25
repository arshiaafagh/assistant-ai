import "server-only";

import { put } from "@vercel/blob";
import {
  deleteGeneratedFilesByIds,
  getDistinctUserIdsWithGeneratedFiles,
  getExpiredGeneratedFiles,
  insertGeneratedFile,
} from "@/lib/db/queries";
import { GENERATED_CODE_BLOB_PREFIX, CODE_EXECUTION_LIMITS } from "./config";
import type { PythonExecutionResult } from "./python-runner";

export type StoredGeneratedFile = {
  id: string;
  filename: string;
  mediaType: string;
  size: number;
  downloadUrl: string;
  downloadPath: string;
};

function blobEnabled() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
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

    if (expired.length === 0) { continue; }

    const blobUrls = expired.map((r) => r.blobUrl);
    await del(blobUrls).catch(() => undefined);

    const ids = expired.map((r) => r.id);
    await deleteGeneratedFilesByIds(ids);

    deletedBlobs += blobUrls.length;
    deletedRows += ids.length;
  }

  return { deletedRows, deletedBlobs };
}
