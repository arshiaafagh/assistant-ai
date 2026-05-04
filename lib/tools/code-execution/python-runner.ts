import "server-only";

import { spawn } from "node:child_process";
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ALLOWED_OUTPUT_EXTENSIONS, CODE_EXECUTION_LIMITS } from "./config";

export type GeneratedFile = {
  filename: string;
  path: string;
  mediaType: string;
  size: number;
  data: Buffer;
};

export type PythonExecutionResult = {
  code: string;
  stdout: string;
  stderr: string;
  files: GeneratedFile[];
  timedOut: boolean;
  exitCode: number | null;
  installed: string[];
  installFailures: { name: string; reason: string }[];
};

export type PythonInputFile = {
  filename: string;
  data: Buffer;
};

// `assistant_runtime.py` provides:
//  - A safe `open()` that pins file writes to ./outputs/.
//  - Convenience helpers (`create_word_docx`, `create_text_pdf`, etc.) that
//    work without any third-party deps. Useful when the model wants a quick
//    output and we don't want to pip-install anything.
//  - When STRICT_IMPORTS=1 (host runner), an import allowlist that rejects
//    anything outside a stdlib subset. The Vercel Sandbox runner runs with
//    STRICT_IMPORTS unset because the microVM (deny-all network, ephemeral
//    fs) is the real isolation boundary.
export const PYTHON_RUNTIME = String.raw`
from __future__ import annotations

import builtins
import html
import os
import pathlib
import tempfile
import textwrap
import zipfile

OUTPUT_DIR = pathlib.Path.cwd() / "outputs"
OUTPUT_DIR.mkdir(exist_ok=True)
CWD = pathlib.Path.cwd().resolve()

_STRICT_IMPORTS = os.environ.get("ASSISTANT_STRICT_IMPORTS") == "1"
_PACKAGE_ROOT = os.environ.get("ASSISTANT_PACKAGES_DIR")
_READ_ROOTS = [CWD, OUTPUT_DIR.resolve()]
if _PACKAGE_ROOT:
    _READ_ROOTS.append(pathlib.Path(_PACKAGE_ROOT).resolve())
# In the sandbox (non-strict mode) the microVM is the real isolation
# boundary. Libraries like openpyxl write to NamedTemporaryFile and then
# re-open the file to stream it into a zip archive — that round-trip
# resolves to /tmp/tmpXXXX, which is outside CWD and PACKAGE_ROOT. Allow
# system temp reads here so common save paths (.xlsx, .pdf, pandas
# engines, etc.) actually work. The host runner stays strict.
if not _STRICT_IMPORTS:
    try:
        _READ_ROOTS.append(pathlib.Path(tempfile.gettempdir()).resolve())
    except OSError:
        pass

_real_open = builtins.open
_real_import = builtins.__import__

# Stdlib-only allowlist. Active only when ASSISTANT_STRICT_IMPORTS=1, which
# the host runner sets. Sandbox runners leave it off because they have full
# OS-level isolation and a curated pip install allowlist on top.
_allowed_modules = {
    "assistant_runtime",
    "_io",
    "argparse",
    "base64",
    "calendar",
    "collections",
    "contextlib",
    "csv",
    "dataclasses",
    "datetime",
    "decimal",
    "enum",
    "fractions",
    "functools",
    "hashlib",
    "html",
    "io",
    "itertools",
    "json",
    "math",
    "operator",
    "os.path",
    "pathlib",
    "random",
    "re",
    "secrets",
    "statistics",
    "string",
    "struct",
    "textwrap",
    "time",
    "typing",
    "unicodedata",
    "uuid",
    "xml.etree.ElementTree",
    "zipfile",
    "zlib",
}

def _resolve_output_path(filename: str) -> pathlib.Path:
    name = pathlib.Path(filename).name
    target = (OUTPUT_DIR / name).resolve()
    if OUTPUT_DIR.resolve() not in target.parents and target != OUTPUT_DIR.resolve():
        raise ValueError("Output path must stay inside the outputs directory")
    return target

def _is_inside(target: pathlib.Path, root: pathlib.Path) -> bool:
    try:
        target = target.resolve()
    except OSError:
        return False
    return target == root or root in target.parents

def _is_inside_outputs(target: pathlib.Path) -> bool:
    return _is_inside(target, OUTPUT_DIR.resolve())

def _is_allowed_absolute_read(target: pathlib.Path) -> bool:
    return any(_is_inside(target, root) for root in _READ_ROOTS)

def safe_open(file, mode="r", *args, **kwargs):
    raw = file
    # Some libraries (e.g. python-docx, openpyxl) pass a Path or BytesIO.
    if hasattr(raw, "__fspath__"):
        raw = os.fspath(raw)
    if not isinstance(raw, (str, bytes)):
        # File descriptors / non-path objects (memfd, pipes, etc.) — let the
        # real open handle them.
        return _real_open(file, mode, *args, **kwargs)
    raw = raw.decode() if isinstance(raw, bytes) else raw

    write_mode = any(flag in mode for flag in ("w", "a", "x", "+"))
    target = pathlib.Path(raw)

    if write_mode:
        # Redirect any write to the outputs directory. We accept both bare
        # filenames ("hi.docx") and absolute paths ("/tmp/hi.docx") and
        # always coerce them into the sandbox-collected outputs/ folder.
        return _real_open(_resolve_output_path(raw), mode, *args, **kwargs)

    # Reads: allow anything inside the working directory tree (so loading
    # data files the user code generates earlier in the run works), reject
    # explicit traversal. Sandbox package roots are also readable so document
    # libraries can load their bundled templates.
    if target.is_absolute():
        if _is_allowed_absolute_read(target):
            return _real_open(target, mode, *args, **kwargs)
        # Reading from /tmp etc. would let user code exfiltrate sandbox state.
        raise PermissionError(f"Reading absolute path '{raw}' is not allowed.")
    if ".." in target.parts:
        raise PermissionError("Reading parent paths is not allowed.")
    return _real_open(raw, mode, *args, **kwargs)

def guarded_import(name, globals=None, locals=None, fromlist=(), level=0):
    if not _STRICT_IMPORTS:
        return _real_import(name, globals, locals, fromlist, level)
    if level > 0:
        return _real_import(name, globals, locals, fromlist, level)
    root = name.split(".", 1)[0]
    if root not in _allowed_modules and name not in _allowed_modules:
        raise ImportError(
            "Import '" + root + "' is not available in the local sandbox. "
            "Run with CODE_EXEC_RUNTIME=sandbox (Vercel Sandbox) for the full "
            "library catalog including pandas, numpy, python-docx, reportlab, etc."
        )
    return _real_import(name, globals, locals, fromlist, level)

# Import runtime dependencies before enabling the strict import guard.
import subprocess as _subprocess  # noqa: E402
import json  # noqa: E402

builtins.open = safe_open
builtins.input = lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("input() is disabled"))
builtins.__import__ = guarded_import

# Lock down a couple of known foot-guns even in the relaxed sandbox.

def _blocked_subprocess(*_args, **_kwargs):
    raise PermissionError("subprocess execution is disabled in the sandbox")

_subprocess.Popen = _blocked_subprocess  # type: ignore[assignment]
_subprocess.run = _blocked_subprocess  # type: ignore[assignment]
_subprocess.call = _blocked_subprocess  # type: ignore[assignment]
_subprocess.check_call = _blocked_subprocess  # type: ignore[assignment]
_subprocess.check_output = _blocked_subprocess  # type: ignore[assignment]

# Force matplotlib to a headless backend before user code imports it. If
# matplotlib is not installed, the env var is harmless.
os.environ.setdefault("MPLBACKEND", "Agg")

def write_text_file(filename: str, content: str) -> str:
    path = _resolve_output_path(filename)
    path.write_text(content, encoding="utf-8")
    return path.name

def write_json_file(filename: str, data) -> str:
    return write_text_file(filename, json.dumps(data, indent=2, ensure_ascii=False))

def write_binary_file(filename: str, data: bytes) -> str:
    path = _resolve_output_path(filename)
    path.write_bytes(data)
    return path.name

def create_text_pdf(filename: str, title: str, body: str) -> str:
    # Minimal PDF writer for simple text documents. It avoids third-party
    # dependencies so this helper works in both the host and sandbox runners.
    path = _resolve_output_path(filename if filename.endswith(".pdf") else f"{filename}.pdf")
    lines = [title, ""] + textwrap.wrap(body, width=88)

    def esc(value: str) -> str:
        return value.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    y = 760
    commands = ["BT", "/F1 12 Tf", "72 760 Td", "14 TL"]
    for line in lines[:48]:
        commands.append(f"({esc(line)}) Tj")
        commands.append("T*")
        y -= 14
        if y < 72:
            break
    commands.append("ET")
    stream = "\n".join(commands).encode("latin-1", "replace")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(stream)).encode("ascii") + b" >>\nstream\n" + stream + b"\nendstream",
    ]
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = []
    for index, obj in enumerate(objects, start=1):
        offsets.append(len(pdf))
        pdf.extend(f"{index} 0 obj\n".encode("ascii"))
        pdf.extend(obj)
        pdf.extend(b"\nendobj\n")
    xref_at = len(pdf)
    pdf.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for offset in offsets:
        pdf.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    pdf.extend(f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n".encode("ascii"))
    path.write_bytes(bytes(pdf))
    return path.name

def create_html_file(filename: str, title: str, body_html: str) -> str:
    safe_title = html.escape(title)
    content = f"<!doctype html><html><head><meta charset='utf-8'><title>{safe_title}</title></head><body>{body_html}</body></html>"
    return write_text_file(filename if filename.endswith(".html") else f"{filename}.html", content)

def create_word_docx(filename: str, text: str, *, title: str = "Document", centered: bool = True) -> str:
    """Stdlib-only docx writer. For richer documents prefer python-docx in the sandbox runner."""
    path = _resolve_output_path(filename if filename.endswith(".docx") else f"{filename}.docx")
    safe_text = html.escape(text)
    safe_title = html.escape(title)
    alignment = '<w:jc w:val="center"/>' if centered else ""
    document_xml = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:tbl>
      <w:tblPr>
        <w:tblW w:w="9360" w:type="dxa"/>
        <w:tblBorders>
          <w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tr>
        <w:trPr><w:trHeight w:val="12960" w:hRule="exact"/></w:trPr>
        <w:tc>
          <w:tcPr><w:tcW w:w="9360" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>
          <w:p>
            <w:pPr>{alignment}</w:pPr>
            <w:r><w:t>{safe_text}</w:t></w:r>
          </w:p>
        </w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>'''
    app_xml = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Assistant</Application></Properties>'''
    core_xml = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>{safe_title}</dc:title></cp:coreProperties>'''
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as docx:
        docx.writestr("[Content_Types].xml", '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>''')
        docx.writestr("_rels/.rels", '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>''')
        docx.writestr("word/_rels/document.xml.rels", '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>''')
        docx.writestr("word/document.xml", document_xml)
        docx.writestr("docProps/core.xml", core_xml)
        docx.writestr("docProps/app.xml", app_xml)
    return path.name

_EXPOSED_HELPERS = {
    "write_text_file": write_text_file,
    "write_json_file": write_json_file,
    "write_binary_file": write_binary_file,
    "create_text_pdf": create_text_pdf,
    "create_html_file": create_html_file,
    "create_word_docx": create_word_docx,
}
for _helper_name, _helper in _EXPOSED_HELPERS.items():
    setattr(builtins, _helper_name, _helper)
`;

export const PYTHON_BOOTSTRAP = `
import pathlib
import resource
import sys

resource.setrlimit(resource.RLIMIT_CPU, (55, 55))
resource.setrlimit(resource.RLIMIT_FSIZE, (32 * 1024 * 1024, 32 * 1024 * 1024))
try:
    resource.setrlimit(resource.RLIMIT_AS, (1024 * 1024 * 1024, 1024 * 1024 * 1024))
except (ValueError, OSError):
    pass

sys.path.insert(0, str(pathlib.Path.cwd()))
import assistant_runtime  # noqa: F401
source = pathlib.Path("user_code.py").read_text(encoding="utf-8")
exec(compile(source, "user_code.py", "exec"), {"__name__": "__main__", "__file__": "user_code.py"})
`;

function mediaTypeFor(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case ".csv":
      return "text/csv";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".html":
      return "text/html";
    case ".jpeg":
    case ".jpg":
      return "image/jpeg";
    case ".json":
      return "application/json";
    case ".md":
      return "text/markdown";
    case ".pdf":
      return "application/pdf";
    case ".png":
      return "image/png";
    case ".pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case ".svg":
      return "image/svg+xml";
    case ".xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case ".xml":
      return "application/xml";
    case ".zip":
      return "application/zip";
    default:
      return "text/plain";
  }
}

function assertCodeLength(code: string) {
  if (code.length > CODE_EXECUTION_LIMITS.codeMaxChars) {
    throw new Error("Generated code exceeded the sandbox code size limit.");
  }
}

function safeInputFilename(filename: string, index: number) {
  const base = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base || `input-${index + 1}.dat`;
}

function appendCapped(current: Buffer[], chunk: Buffer, maxBytes: number) {
  const used = current.reduce((sum, item) => sum + item.length, 0);
  if (used >= maxBytes) {
    return;
  }
  current.push(chunk.subarray(0, Math.max(0, maxBytes - used)));
}

async function collectOutputFiles(
  outputsDir: string
): Promise<GeneratedFile[]> {
  const entries = await readdir(outputsDir, { withFileTypes: true }).catch(
    () => []
  );
  const files: GeneratedFile[] = [];
  let totalBytes = 0;

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (!ALLOWED_OUTPUT_EXTENSIONS.has(ext)) {
      continue;
    }

    const filePath = path.join(outputsDir, entry.name);
    const info = await stat(filePath);
    if (info.size > CODE_EXECUTION_LIMITS.maxOutputFileBytes) {
      continue;
    }
    if (totalBytes + info.size > CODE_EXECUTION_LIMITS.maxTotalOutputBytes) {
      continue;
    }
    if (files.length >= CODE_EXECUTION_LIMITS.maxOutputFiles) {
      break;
    }

    totalBytes += info.size;
    files.push({
      filename: entry.name,
      path: filePath,
      mediaType: mediaTypeFor(entry.name),
      size: info.size,
      data: await readFile(filePath),
    });
  }

  return files;
}

export type RunPythonInput = {
  code: string;
  runId: string;
  inputFiles?: PythonInputFile[];
  // Validated package names. Host runner ignores requirements (the local
  // allowlist is stdlib-only); sandbox runner installs them.
  requirements?: string[];
};

export async function runPythonInSandbox({
  code,
  inputFiles = [],
  runId,
}: RunPythonInput): Promise<PythonExecutionResult> {
  assertCodeLength(code);

  const root = path.join(tmpdir(), "assistant-code-runs", runId);
  const outputsDir = path.join(root, "outputs");
  await mkdir(outputsDir, { recursive: true });

  try {
    await writeFile(path.join(root, "assistant_runtime.py"), PYTHON_RUNTIME);
    await writeFile(path.join(root, "user_code.py"), code);
    await writeFile(path.join(root, "__runner__.py"), PYTHON_BOOTSTRAP);
    await Promise.all(
      inputFiles.map((file, index) =>
        writeFile(
          path.join(root, safeInputFilename(file.filename, index)),
          file.data
        )
      )
    );

    const python = spawn("python3", ["-I", "__runner__.py"], {
      cwd: root,
      env: {
        PATH: "/usr/bin:/bin",
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        HOME: root,
        NODE_ENV: process.env.NODE_ENV ?? "production",
        PYTHONNOUSERSITE: "1",
        PYTHONDONTWRITEBYTECODE: "1",
        PYTHONHASHSEED: "0",
        ASSISTANT_STRICT_IMPORTS: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    python.stdin.end();

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      python.kill("SIGKILL");
    }, CODE_EXECUTION_LIMITS.timeoutMs);

    python.stdout.on("data", (chunk: Buffer) => {
      appendCapped(stdoutChunks, chunk, CODE_EXECUTION_LIMITS.stdoutMaxBytes);
    });
    python.stderr.on("data", (chunk: Buffer) => {
      appendCapped(stderrChunks, chunk, CODE_EXECUTION_LIMITS.stderrMaxBytes);
    });

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      python.on("error", reject);
      python.on("close", (closedCode) => resolve(closedCode));
    });
    clearTimeout(timer);

    return {
      code,
      stdout: Buffer.concat(stdoutChunks).toString("utf-8"),
      stderr: Buffer.concat(stderrChunks).toString("utf-8"),
      files: await collectOutputFiles(outputsDir),
      timedOut,
      exitCode,
      installed: [],
      installFailures: [],
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export function getCodeRunner(): (
  params: RunPythonInput
) => Promise<PythonExecutionResult> {
  const useVercelSandbox =
    process.env.VERCEL === "1" || process.env.CODE_EXEC_RUNTIME === "sandbox";

  if (useVercelSandbox) {
    return ({ code, inputFiles, runId, requirements }) =>
      import("./sandbox-runner").then((m) =>
        m.runPythonInVercelSandbox({ code, inputFiles, runId, requirements })
      );
  }

  return runPythonInSandbox;
}
