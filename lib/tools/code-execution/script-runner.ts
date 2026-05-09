import "server-only";

import { Sandbox } from "@vercel/sandbox";
import { CODE_EXECUTION_LIMITS } from "./config";
import {
  CappedWritable,
  type CollectedFile,
  collectFromWorkDir,
  collectSandboxOutputFiles,
  safeInputFilename,
} from "./output-collector";
import type {
  PythonExecutionResult,
  PythonInputFile,
  RunPythonInput,
} from "./python-runner";
import { runPythonInVercelSandbox } from "./sandbox-runner";

// Domains reachable during the install phase only. Deny-all is applied
// before user code starts (same policy as the Python runner).
const INSTALL_NETWORK_POLICY = {
  allow: [
    "pypi.org",
    "*.pypi.org",
    "files.pythonhosted.org",
    "*.pythonhosted.org",
  ],
};

const WORK_DIR = "/tmp/assistant_run";

export type ScriptLanguage = "bash" | "python" | "node";

export type RunScriptInput = {
  language: ScriptLanguage;
  code: string;
  runId: string;
  inputFiles?: PythonInputFile[];
  // Only used when language === "python".
  requirements?: string[];
};

/**
 * Run a bash or Node.js script inside a Vercel Sandbox microVM.
 *
 * The sandbox `runtime` stays "python3.13" because that is the image that
 * guarantees a complete Linux environment with Python. bash and Node.js
 * are dispatched as runCommand calls against the same image.
 */
async function runBashOrNodeInVercelSandbox(
  language: "bash" | "node",
  code: string,
  _runId: string,
  inputFiles: PythonInputFile[] = []
): Promise<PythonExecutionResult> {
  const sandbox = await Sandbox.create({
    runtime: "python3.13",
    networkPolicy: INSTALL_NETWORK_POLICY,
    timeout:
      CODE_EXECUTION_LIMITS.timeoutMs + CODE_EXECUTION_LIMITS.installTimeoutMs,
    resources: { vcpus: 2 },
  });

  try {
    const outputsDir = `${WORK_DIR}/outputs`;
    await sandbox.fs.mkdir(outputsDir, { recursive: true });

    const scriptFilename =
      language === "bash" ? "user_code.sh" : "user_code.js";
    await sandbox.fs.writeFile(`${WORK_DIR}/${scriptFilename}`, code);

    await Promise.all(
      inputFiles.map((file, index) =>
        sandbox.fs.writeFile(
          `${WORK_DIR}/${safeInputFilename(file.filename, index)}`,
          file.data
        )
      )
    );

    // Cut network before user code runs.
    await sandbox.updateNetworkPolicy("deny-all").catch(() => undefined);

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

    const cmd = language === "bash" ? "bash" : "node";
    const args =
      language === "bash"
        ? ["-euo", "pipefail", scriptFilename]
        : [scriptFilename];

    try {
      const result = await sandbox.runCommand({
        cmd,
        args,
        cwd: WORK_DIR,
        env: {
          PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
          HOME: WORK_DIR,
          TMPDIR: WORK_DIR,
          LANG: "C.UTF-8",
          LC_ALL: "C.UTF-8",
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

    let files: CollectedFile[] = [];
    if (!timedOut) {
      files = await collectSandboxOutputFiles(sandbox, outputsDir);

      // Safety net: bash/node scripts that wrote deliverables to the
      // working directory instead of outputs/ would otherwise be lost.
      if (files.length === 0) {
        files = await collectFromWorkDir(
          sandbox,
          WORK_DIR,
          new Set([
            scriptFilename,
            ...inputFiles.map((file, index) =>
              safeInputFilename(file.filename, index)
            ),
          ])
        );
      }
    }

    return {
      code,
      stdout: stdoutWriter.text(),
      stderr: stderrWriter.text(),
      files,
      timedOut,
      exitCode,
      installed: [],
      installFailures: [],
    };
  } finally {
    await sandbox.stop().catch(() => undefined);
  }
}

/**
 * Top-level language dispatcher for the code-execution tool.
 * Python traffic is delegated to the existing runPythonInVercelSandbox
 * (which handles pip installs, import verification, and the Python
 * runtime helpers). Bash and Node go through the lighter-weight
 * runBashOrNodeInVercelSandbox.
 */
export function runScriptInVercelSandbox(
  input: RunScriptInput
): Promise<PythonExecutionResult> {
  const { language, code, runId, inputFiles, requirements } = input;

  if (language === "python") {
    const pythonInput: RunPythonInput = {
      code,
      runId,
      inputFiles,
      requirements,
    };
    return runPythonInVercelSandbox(pythonInput);
  }

  return runBashOrNodeInVercelSandbox(language, code, runId, inputFiles);
}

/**
 * Returns the appropriate script runner based on the environment.
 * In production (Vercel) or when CODE_EXEC_RUNTIME=sandbox, returns the
 * Vercel Sandbox dispatcher. Otherwise returns a host-mode fallback that
 * only supports Python (the existing behavior).
 */
export function getScriptRunner(): (
  params: RunScriptInput
) => Promise<PythonExecutionResult> {
  const useVercelSandbox =
    process.env.VERCEL === "1" || process.env.CODE_EXEC_RUNTIME === "sandbox";

  if (useVercelSandbox) {
    return (params) => runScriptInVercelSandbox(params);
  }

  // Host (local dev) runner: only Python is supported. Bash/node scripts
  // in local mode raise a clear error rather than silently executing arbitrary
  // shell commands on the developer's machine.
  return async (params) => {
    if (params.language !== "python") {
      throw new Error(
        `Local dev mode only supports language "python". Set CODE_EXEC_RUNTIME=sandbox to enable bash and node execution in a Vercel Sandbox microVM.`
      );
    }
    const { runPythonInSandbox } = await import("./python-runner");
    return runPythonInSandbox({
      code: params.code,
      runId: params.runId,
      inputFiles: params.inputFiles,
      requirements: params.requirements,
    });
  };
}
