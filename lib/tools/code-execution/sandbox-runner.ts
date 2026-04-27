import "server-only";

import path from "node:path";
import { Writable } from "node:stream";
import { Sandbox } from "@vercel/sandbox";
import {
  ALLOWED_OUTPUT_EXTENSIONS,
  CODE_EXECUTION_LIMITS,
  PREINSTALLED_PYTHON_PACKAGES,
} from "./config";
import type { PythonExecutionResult, RunPythonInput } from "./python-runner";
import { PYTHON_BOOTSTRAP, PYTHON_RUNTIME } from "./python-runner";

const WORK_DIR = "/tmp/assistant_run";
const PIP_CACHE_DIR = "/tmp/assistant_pip_cache";
// Packages are installed here (with `pip install --target`) and the user run
// loads them via PYTHONPATH. This sidesteps Vercel Sandbox's default pip
// behaviour, which lands wheels in a user-site location that PYTHONNOUSERSITE
// would hide. Using an explicit dir is deterministic and makes the verify
// step's "is this importable?" check straightforward.
const PACKAGES_DIR = "/tmp/assistant_packages";

// PyPI hosts the sandbox is allowed to reach during the install phase. The
// network policy is flipped back to "deny-all" before the user's code runs,
// so user code never has any outbound access — including to PyPI.
const PYPI_DOMAINS = [
  "pypi.org",
  "*.pypi.org",
  "files.pythonhosted.org",
  "*.pythonhosted.org",
];

// Mapping from PyPI distribution name to the import name used by Python. The
// import-name view is what the model and the verify step actually care about
// — pip-name "python-docx" is "import docx" at runtime, etc.
const IMPORT_NAME_BY_PIP_NAME: Record<string, string> = {
  numpy: "numpy",
  pandas: "pandas",
  matplotlib: "matplotlib",
  Pillow: "PIL",
  "python-docx": "docx",
  openpyxl: "openpyxl",
  reportlab: "reportlab",
  pypdf: "pypdf",
  "python-pptx": "pptx",
  markdown: "markdown",
  beautifulsoup4: "bs4",
  lxml: "lxml",
};

function importNameFor(pipName: string): string {
  return IMPORT_NAME_BY_PIP_NAME[pipName] ?? pipName.replace(/-/g, "_");
}

function safeInputFilename(filename: string, index: number) {
  const base = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base || `input-${index + 1}.dat`;
}

class CappedWritable extends Writable {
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

function pipSpec(name: string, pin?: string): string {
  return pin ? `${name}==${pin}` : name;
}

async function pipInstall(
  sandbox: Sandbox,
  specs: string[],
  signal: AbortSignal
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  if (specs.length === 0) {
    return { ok: true, stdout: "", stderr: "" };
  }

  const stdout = new CappedWritable(64 * 1024);
  const stderr = new CappedWritable(64 * 1024);

  const result = await sandbox.runCommand({
    cmd: "python3",
    args: [
      "-m",
      "pip",
      "install",
      "--quiet",
      "--disable-pip-version-check",
      "--no-warn-script-location",
      "--no-input",
      "--no-user",
      "--target",
      PACKAGES_DIR,
      "--upgrade",
      "--cache-dir",
      PIP_CACHE_DIR,
      ...specs,
    ],
    cwd: WORK_DIR,
    env: {
      PIP_DISABLE_PIP_VERSION_CHECK: "1",
      PIP_NO_INPUT: "1",
      PIP_CACHE_DIR,
      // `--target` + `PYTHONUSERBASE` together prevent pip from defaulting
      // to user-site under any circumstance.
      PYTHONUSERBASE: "/dev/null",
    },
    stdout,
    stderr,
    signal,
  });

  return {
    ok: result.exitCode === 0,
    stdout: stdout.text(),
    stderr: stderr.text(),
  };
}

// Verifies that the import names corresponding to `pipNames` actually resolve
// from the packages directory. This catches the case where pip exits 0 but a
// wheel didn't land where the user run will look for it (the bug that made
// `from docx import Document` fail despite python-docx being on the install
// list). Returns the list of pip names whose import is broken.
async function verifyImports(
  sandbox: Sandbox,
  pipNames: string[],
  signal: AbortSignal
): Promise<string[]> {
  if (pipNames.length === 0) {
    return [];
  }

  const importNames = pipNames.map((name) => [name, importNameFor(name)]);
  const probe = `
import importlib, json, sys
sys.path.insert(0, ${JSON.stringify(PACKAGES_DIR)})
broken = []
for pip_name, import_name in ${JSON.stringify(importNames)}:
    try:
        importlib.import_module(import_name)
    except Exception as exc:
        broken.append({"pip": pip_name, "error": f"{type(exc).__name__}: {exc}"})
print(json.dumps(broken))
`;

  const stdout = new CappedWritable(16 * 1024);
  const stderr = new CappedWritable(16 * 1024);
  const result = await sandbox.runCommand({
    cmd: "python3",
    args: ["-I", "-c", probe],
    cwd: WORK_DIR,
    env: {
      PYTHONPATH: PACKAGES_DIR,
      PYTHONNOUSERSITE: "1",
      PYTHONDONTWRITEBYTECODE: "1",
    },
    stdout,
    stderr,
    signal,
  });

  if (result.exitCode !== 0) {
    return pipNames;
  }

  const raw = stdout.text().trim();
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as { pip: string; error: string }[];
    return parsed.map((entry) => entry.pip);
  } catch {
    return pipNames;
  }
}

export async function runPythonInVercelSandbox({
  code,
  inputFiles = [],
  runId: _runId,
  requirements = [],
}: RunPythonInput): Promise<PythonExecutionResult> {
  // Allow pypi during install phase. Once user code runs, we flip to
  // deny-all so the model can't smuggle data out via DNS/HTTP.
  const installNetworkPolicy = {
    allow: PYPI_DOMAINS,
  };

  const sandbox = await Sandbox.create({
    runtime: "python3.13",
    networkPolicy: installNetworkPolicy,
    timeout:
      CODE_EXECUTION_LIMITS.timeoutMs +
      CODE_EXECUTION_LIMITS.installTimeoutMs +
      30_000,
    resources: { vcpus: 2 },
  });

  const installController = new AbortController();
  const installTimer = setTimeout(
    () => installController.abort(),
    CODE_EXECUTION_LIMITS.installTimeoutMs
  );

  let installed: string[] = [];
  const installFailures: { name: string; reason: string }[] = [];

  const baseNames = PREINSTALLED_PYTHON_PACKAGES.map((p) => p.name);
  const extraNames = requirements.filter(
    (name) => !PREINSTALLED_PYTHON_PACKAGES.some((p) => p.name === name)
  );

  try {
    await sandbox.fs.mkdir(`${WORK_DIR}/outputs`, { recursive: true });
    await sandbox.fs.mkdir(PIP_CACHE_DIR, { recursive: true });
    await sandbox.fs.mkdir(PACKAGES_DIR, { recursive: true });

    await Promise.all([
      sandbox.fs.writeFile(`${WORK_DIR}/assistant_runtime.py`, PYTHON_RUNTIME),
      sandbox.fs.writeFile(`${WORK_DIR}/user_code.py`, code),
      sandbox.fs.writeFile(`${WORK_DIR}/__runner__.py`, PYTHON_BOOTSTRAP),
      ...inputFiles.map((file, index) =>
        sandbox.fs.writeFile(
          `${WORK_DIR}/${safeInputFilename(file.filename, index)}`,
          file.data
        )
      ),
    ]);

    const baseSpecs = PREINSTALLED_PYTHON_PACKAGES.map((p) =>
      pipSpec(p.name, p.pin)
    );
    const extraSpecs = extraNames.map((name) => pipSpec(name));

    // One pip invocation for everything keeps the resolver fast and
    // deterministic. If it fails, we fall back to per-package installs so
    // a single broken extra doesn't sink the whole run.
    const combined = await pipInstall(
      sandbox,
      [...baseSpecs, ...extraSpecs],
      installController.signal
    );

    if (combined.ok) {
      installed = [...baseSpecs, ...extraSpecs];
    } else {
      // Retry: pre-installed first, then each extra individually so we can
      // attribute failures to specific packages.
      const baseResult = await pipInstall(
        sandbox,
        baseSpecs,
        installController.signal
      );
      if (!baseResult.ok) {
        throw new Error(
          `Failed to install pre-installed Python packages: ${truncate(baseResult.stderr || baseResult.stdout, 500)}`
        );
      }
      installed = [...baseSpecs];

      for (const spec of extraSpecs) {
        const single = await pipInstall(
          sandbox,
          [spec],
          installController.signal
        );
        if (single.ok) {
          installed.push(spec);
        } else {
          installFailures.push({
            name: spec,
            reason: truncate(single.stderr || single.stdout, 200),
          });
        }
      }
    }

    // Sanity-check imports. Catches the "pip exit 0 but module not visible"
    // mode that produced ModuleNotFoundError at runtime. If a base package
    // can't be imported, we fail the whole run with a clear message — the
    // sandbox is then unusable for what the user asked for.
    const installedExtraNames = installed
      .filter((spec) => !baseSpecs.includes(spec))
      .map((spec) => spec.split("==")[0]);
    const broken = await verifyImports(
      sandbox,
      [...baseNames, ...installedExtraNames],
      installController.signal
    );
    const brokenBase = broken.filter((name) => baseNames.includes(name));
    if (brokenBase.length > 0) {
      throw new Error(
        `Pre-installed packages did not become importable after install: ${brokenBase.join(", ")}. The sandbox runtime may be misconfigured.`
      );
    }
    for (const brokenExtra of broken.filter(
      (name) => !baseNames.includes(name)
    )) {
      installFailures.push({
        name: brokenExtra,
        reason: "installed but not importable",
      });
    }
  } catch (err) {
    clearTimeout(installTimer);
    await sandbox.stop().catch(() => undefined);
    throw err;
  }
  clearTimeout(installTimer);

  // Cut network access before user code runs.
  await sandbox.updateNetworkPolicy("deny-all").catch(() => undefined);

  try {
    const stdoutWriter = new CappedWritable(
      CODE_EXECUTION_LIMITS.stdoutMaxBytes
    );
    const stderrWriter = new CappedWritable(
      CODE_EXECUTION_LIMITS.stderrMaxBytes
    );

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      CODE_EXECUTION_LIMITS.timeoutMs
    );

    let timedOut = false;
    let exitCode: number | null = null;

    try {
      const result = await sandbox.runCommand({
        cmd: "python3",
        // `-I` already implies isolated mode (no PYTHONPATH lookup), so we
        // drop it here in favour of explicit PYTHONPATH=PACKAGES_DIR.
        args: ["__runner__.py"],
        cwd: WORK_DIR,
        env: {
          MPLBACKEND: "Agg",
          PYTHONPATH: PACKAGES_DIR,
          ASSISTANT_PACKAGES_DIR: PACKAGES_DIR,
          PYTHONNOUSERSITE: "1",
          PYTHONDONTWRITEBYTECODE: "1",
          PYTHONUSERBASE: "/dev/null",
          HOME: WORK_DIR,
        },
        stdout: stdoutWriter,
        stderr: stderrWriter,
        signal: controller.signal,
      });
      exitCode = result.exitCode;
    } catch (err) {
      if (
        err instanceof Error &&
        (err.name === "AbortError" || err.message.includes("abort"))
      ) {
        timedOut = true;
        exitCode = null;
      } else {
        throw err;
      }
    } finally {
      clearTimeout(timer);
    }

    const files = timedOut ? [] : await collectSandboxOutputFiles(sandbox);

    return {
      code,
      stdout: stdoutWriter.text(),
      stderr: stderrWriter.text(),
      files,
      timedOut,
      exitCode,
      installed,
      installFailures,
    };
  } finally {
    await sandbox.stop().catch(() => undefined);
  }
}

function truncate(value: string, max: number): string {
  if (value.length <= max) {
    return value.trim();
  }
  return `${value.slice(0, max).trim()}…`;
}

async function collectSandboxOutputFiles(
  sandbox: Sandbox
): Promise<PythonExecutionResult["files"]> {
  const outputsDir = `${WORK_DIR}/outputs`;

  const exists = await sandbox.fs.exists(outputsDir);
  if (!exists) {
    return [];
  }

  const entries = await sandbox.fs.readdir(outputsDir).catch(() => []);
  const files: PythonExecutionResult["files"] = [];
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
