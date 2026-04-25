import { runRetentionForAllUsers } from "@/lib/skills/code-execution/blob-storage";

export const maxDuration = 300;

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  const expected = process.env.CRON_SECRET
    ? `Bearer ${process.env.CRON_SECRET}`
    : undefined;

  if (expected && authHeader !== expected) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const result = await runRetentionForAllUsers();
    return Response.json({
      ok: true,
      deletedRows: result.deletedRows,
      deletedBlobs: result.deletedBlobs,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
