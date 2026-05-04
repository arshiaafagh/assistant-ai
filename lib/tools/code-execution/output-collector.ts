import "server-only";

import path from "node:path";
import { Writable } from "node:stream";
import type { Sandbox } from "@vercel/sandbox";
import { ALLOWED_OUTPUT_EXTENSIONS, CODE_EXECUTION_LIMITS } from "./config";

export class CappedWritable extends Writable {
  private readonly _chunks: Buffer[] = [];
  private _size = 0;
  private readonly maxBytes: number;

  constructor(maxBytes: number) {
    super();
    this.maxBytes = maxBytes;
  }

  override _write(chunk: Buffer, _enc: BufferEncoding, cb: () => void) {
    const remaining = this.maxBytes - this._size;
    if (remaining > 0) {
      const slice = chunk.subarray(0, Math.min(chunk.length, remaining));
      this._chunks.push(slice);
      this._size += slice.length;
    }
    cb();
  }

  text(): string {
    return Buffer.concat(this._chunks).toString("utf-8");
  }
}

export function mediaTypeFor(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case ".csv":
      return "text/csv";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".epub":
      return "application/epub+zip";
    case ".gif":
      return "image/gif";
    case ".gz":
    case ".tgz":
      return "application/gzip";
    case ".html":
      return "text/html";
    case ".ics":
      return "text/calendar";
    case ".ico":
      return "image/x-icon";
    case ".jpeg":
    case ".jpg":
      return "image/jpeg";
    case ".json":
      return "application/json";
    case ".m4a":
      return "audio/mp4";
    case ".md":
      return "text/markdown";
    case ".mov":
      return "video/quicktime";
    case ".mp3":
      return "audio/mpeg";
    case ".mp4":
      return "video/mp4";
    case ".odt":
      return "application/vnd.oasis.opendocument.text";
    case ".ogg":
      return "audio/ogg";
    case ".pdf":
      return "application/pdf";
    case ".png":
      return "image/png";
    case ".pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case ".rtf":
      return "application/rtf";
    case ".svg":
      return "image/svg+xml";
    case ".tar":
      return "application/x-tar";
    case ".tiff":
    case ".tif":
      return "image/tiff";
    case ".wav":
      return "audio/wav";
    case ".webm":
      return "video/webm";
    case ".webp":
      return "image/webp";
    case ".xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case ".xml":
      return "application/xml";
    case ".zip":
    case ".7z":
      return "application/zip";
    default:
      return "text/plain";
  }
}

export function safeInputFilename(filename: string, index: number) {
  const base = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base || `input-${index + 1}.dat`;
}

export function truncate(value: string, max: number): string {
  if (value.length <= max) {
    return value.trim();
  }
  return `${value.slice(0, max).trim()}…`;
}

export type CollectedFile = {
  filename: string;
  path: string;
  mediaType: string;
  size: number;
  data: Buffer;
};

/**
 * Scan a flat directory for files matching ALLOWED_OUTPUT_EXTENSIONS,
 * skipping anything in `excludeNames` (e.g. user_code files, the outputs
 * subdir itself). Used as a safety-net collector for files the script
 * accidentally wrote to the working directory instead of outputs/.
 */
export async function collectFromWorkDir(
  sandbox: Sandbox,
  workDir: string,
  excludeNames: Set<string>
): Promise<CollectedFile[]> {
  const entries = await sandbox.fs.readdir(workDir).catch(() => [] as string[]);
  const collected: CollectedFile[] = [];
  let totalBytes = 0;

  for (const name of entries) {
    if (excludeNames.has(name) || name === "outputs") {
      continue;
    }
    const lastDot = name.lastIndexOf(".");
    const ext = lastDot >= 0 ? name.slice(lastDot).toLowerCase() : "";
    if (!ALLOWED_OUTPUT_EXTENSIONS.has(ext)) {
      continue;
    }

    const filePath = `${workDir}/${name}`;
    const info = await sandbox.fs.stat(filePath).catch(() => null);
    if (!info || info.size > CODE_EXECUTION_LIMITS.maxOutputFileBytes) {
      continue;
    }
    if (totalBytes + info.size > CODE_EXECUTION_LIMITS.maxTotalOutputBytes) {
      continue;
    }
    if (collected.length >= CODE_EXECUTION_LIMITS.maxOutputFiles) {
      break;
    }

    const data = await sandbox.fs.readFile(filePath).catch(() => null);
    if (!data) {
      continue;
    }

    totalBytes += info.size;
    collected.push({
      filename: name,
      path: filePath,
      mediaType: mediaTypeFor(name),
      size: info.size,
      data,
    });
  }

  return collected;
}

export async function collectSandboxOutputFiles(
  sandbox: Sandbox,
  outputsDir: string
): Promise<CollectedFile[]> {
  const exists = await sandbox.fs.exists(outputsDir);
  if (!exists) {
    return [];
  }

  const entries = await sandbox.fs.readdir(outputsDir).catch(() => []);
  const files: CollectedFile[] = [];
  let totalBytes = 0;

  for (const name of entries) {
    const ext = path.extname(name).toLowerCase();
    if (!ALLOWED_OUTPUT_EXTENSIONS.has(ext)) {
      continue;
    }

    const filePath = `${outputsDir}/${name}`;
    const info = await sandbox.fs.stat(filePath).catch(() => null);
    if (!info) {
      continue;
    }
    if (info.size > CODE_EXECUTION_LIMITS.maxOutputFileBytes) {
      continue;
    }
    if (totalBytes + info.size > CODE_EXECUTION_LIMITS.maxTotalOutputBytes) {
      continue;
    }
    if (files.length >= CODE_EXECUTION_LIMITS.maxOutputFiles) {
      break;
    }

    const data = await sandbox.fs.readFile(filePath).catch(() => null);
    if (!data) {
      continue;
    }

    totalBytes += info.size;
    files.push({
      filename: name,
      path: filePath,
      mediaType: mediaTypeFor(name),
      size: info.size,
      data,
    });
  }

  return files;
}
