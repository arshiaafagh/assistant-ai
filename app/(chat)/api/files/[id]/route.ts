import { readFile } from "node:fs/promises";
import { auth } from "@/app/(auth)/auth";
import { getGeneratedFileById } from "@/lib/db/queries";
import { resolveLocalGeneratedFilePath } from "@/lib/skills/code-execution/blob-storage";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { id } = await params;
  if (!id) {
    return new Response("Missing id", { status: 400 });
  }

  const row = await getGeneratedFileById(id).catch(() => null);
  if (!row) {
    return new Response("Not found", { status: 404 });
  }

  if (row.userId !== session.user.id) {
    return new Response("Forbidden", { status: 403 });
  }

  const localFilePath =
    process.env.NODE_ENV !== "production"
      ? resolveLocalGeneratedFilePath(row.blobUrl)
      : null;
  if (localFilePath) {
    const data = await readFile(localFilePath).catch(() => null);
    if (!data) {
      return new Response("File unavailable", { status: 404 });
    }

    const safeFilename = row.filename.replace(/[^\w.-]/gu, "_");
    return new Response(data, {
      status: 200,
      headers: {
        "Content-Type": row.mediaType,
        "Content-Length": String(row.size),
        "Content-Disposition": `attachment; filename="${safeFilename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  }

  const upstream = await fetch(row.blobUrl);
  if (!upstream.ok) {
    return new Response("File unavailable", { status: 502 });
  }

  const safeFilename = row.filename.replace(/[^\w.-]/gu, "_");
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": row.mediaType,
      "Content-Length": String(row.size),
      "Content-Disposition": `attachment; filename="${safeFilename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
