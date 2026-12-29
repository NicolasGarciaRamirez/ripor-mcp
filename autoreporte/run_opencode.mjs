import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOME = os.homedir();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const OPENCODE =
  process.env.OPENCODE_BIN || path.join(HOME, ".opencode/bin/opencode");

export async function runOpencode(
  agent,
  prompt,
  title,
  {
    timeoutMs = 240_000,
    log = console.log,
    format = null,
    sessionId = null,
  } = {},
) {
  const stamp = `${process.pid}-${Date.now()}`;
  const outPath = path.join(os.tmpdir(), `ripor-agent-${stamp}.out`);
  const errPath = path.join(os.tmpdir(), `ripor-agent-${stamp}.err`);
  const outFd = fs.openSync(outPath, "w");
  const errFd = fs.openSync(errPath, "w");
  const args = ["run", "--agent", agent, "--dir", ROOT];
  if (format) args.push("--format", format);
  if (sessionId) args.push("--session", sessionId);
  args.push("--title", title, prompt);

  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    const child = spawn(OPENCODE, args, {
      cwd: ROOT,
      env: { ...process.env },
      stdio: ["ignore", outFd, errFd],
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {}
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
      }, 5000);
    }, timeoutMs);

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let stdout = "";
      let stderr = "";
      try {
        fs.closeSync(outFd);
      } catch {}
      try {
        fs.closeSync(errFd);
      } catch {}
      try {
        stdout = fs.readFileSync(outPath, "utf8");
      } catch {}
      try {
        stderr = fs.readFileSync(errPath, "utf8");
      } catch {}
      try {
        fs.unlinkSync(outPath);
      } catch {}
      try {
        fs.unlinkSync(errPath);
      } catch {}
      if (stderr) log(`[${agent}] stderr: ${stderr.slice(0, 2000)}`);
      log(
        `[${agent}] exit code=${code} signal=${signal} timedOut=${timedOut} bytes=${stdout.length}`,
      );
      resolve({ stdout, stderr, code, signal, timedOut });
    };

    child.on("error", (error) => {
      log(`[${agent}] spawn error: ${error.message}`);
      finish(-1, null);
    });
    child.on("exit", (code, signal) => finish(code, signal));
  });
}
