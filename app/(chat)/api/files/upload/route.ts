import { put } from "@vercel/blob";
import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/app/(auth)/auth";

const ALLOWED_FILE_TYPES = [
  "image/jpeg",
  "image/png",
  "text/csv",
  "application/csv",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/json",
] as const;

function inferContentType(filename: string, fallback: string) {
  if (fallback) {
    return fallback;
  }

  const extension = filename.toLowerCase().split(".").at(-1);
  switch (extension) {
    case "csv":
      return "text/csv";
    case "json":
      return "application/json";
    case "xls":
      return "application/vnd.ms-excel";
    case "xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    default:
      return "application/octet-stream";
  }
}

const FileSchema = z
  .object({
    file: z.instanceof(Blob).refine((file) => file.size <= 5 * 1024 * 1024, {
      message: "File size should be less than 5MB",
    }),
    filename: z.string().min(1),
  })
  .refine(
    ({ file, filename }) => {
      const extension = filename.toLowerCase().split(".").at(-1);
      return (
        ALLOWED_FILE_TYPES.includes(
          file.type as (typeof ALLOWED_FILE_TYPES)[number]
        ) || ["csv", "xls", "xlsx", "json"].includes(extension ?? "")
      );
    },
    {
      message: "File type should be JPEG, PNG, CSV, XLSX, XLS, or JSON",
      path: ["file"],
    }
  );

export async function POST(request: Request) {
  const session = await auth();

  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (request.body === null) {
    return new Response("Request body is empty", { status: 400 });
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file") as Blob;

    if (!file) {
      return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
    }

    const filename = (formData.get("file") as File).name;
    const validatedFile = FileSchema.safeParse({ file, filename });

    if (!validatedFile.success) {
      const errorMessage = validatedFile.error.errors
        .map((error) => error.message)
        .join(", ");

      return NextResponse.json({ error: errorMessage }, { status: 400 });
    }

    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const fileBuffer = await file.arrayBuffer();
    const contentType = inferContentType(filename, file.type);

    try {
      const data = await put(`${safeName}`, fileBuffer, {
        access: "public",
        contentType,
      });

      return NextResponse.json({ ...data, contentType });
    } catch (_error) {
      return NextResponse.json({ error: "Upload failed" }, { status: 500 });
    }
  } catch (_error) {
    return NextResponse.json(
      { error: "Failed to process request" },
      { status: 500 }
    );
  }
}
