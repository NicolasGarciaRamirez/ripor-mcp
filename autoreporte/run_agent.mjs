#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { agentProvider, loadConfig, setting } from "./config.mjs";

const HOME = os.homedir();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const AGENTS_DIR = path.join(HERE, "agents");

const BUILTIN_BINARIES = {
  claude: "claude",
  codex: "codex",
  cursor: "cursor-agent",
};

const BUILTIN_ARGS = {
  claude: ["-p", "{prompt}", "--output-format", "text"],
  codex: ["exec", "{prompt}"],
  cursor: ["-p", "{prompt}"],
  custom: [],
};

function stripFrontmatter(text) {
  const match = String(text || "").match(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n/);
  return match ? text.slice(match[0].length) : text;
}

function renderPlaceholders(text, config) {
  const userName =
    setting("AUTHOR_NAME", config, "") ||
    setting("AZURE_ASSIGNEE", config, "") ||
    "el usuario";
  const values = {
    HOME,
    ROOT,
    USER_NAME: userName,
    PROJECT_ID: setting("RIPOR_PROJECT_ID", config, "193"),
    TASK_ID: setting("RIPOR_TASK_ID", config, "3036"),
    TRANSPORT: setting("RIPOR_TRANSPORT", config, "moto_particular"),
    MODEL: setting("AUTOREPORTE_MODEL", config, "opencode-go/deepseek-v4.1-flash"),
  };
  return String(text || "").replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match,
  );
}

function roleInstructions(role, config) {
  const file = path.join(AGENTS_DIR, `${role}.md`);
  if (!fs.existsSync(file)) return "";
  const body = stripFrontmatter(fs.readFileSync(file, "utf8")).trim();
  return renderPlaceholders(body, config);
}

function parseArgsList(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {}
  }
  const args = [];
  let current = "";
  let quote = "";
  let escaped = false;
  for (const char of text) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) args.push(current);
  return args;
}

function buildInvocation(role, prompt, title, config, { format, sessionId }) {
  const provider = agentProvider(config);
  if (provider === "opencode" || provider === "opencode-cli") {
    const command = setting(
      "OPENCODE_BIN",
      config,
      path.join(HOME, ".opencode/bin/opencode"),
    );
    const args = ["run", "--agent", role, "--dir", ROOT];
    if (format) args.push("--format", format);
    if (sessionId) args.push("--session", sessionId);
    args.push("--title", title, prompt);
    return { provider: "opencode", command, args, stdin: null };
  }

  const instructions = roleInstructions(role, config);
  const fullPrompt = instructions ? `${instructions}\n\n---\n\n${prompt}` : prompt;

  let command;
  if (provider === "custom") {
    command = setting("AUTOREPORTE_AGENT_CMD", config, "");
    if (!command) {
      throw new Error(
        "AUTOREPORTE_AGENT=custom requiere AUTOREPORTE_AGENT_CMD en autoreporte.env.",
      );
    }
  } else if (BUILTIN_BINARIES[provider]) {
    command = setting(
      "AUTOREPORTE_AGENT_CMD",
      config,
      BUILTIN_BINARIES[provider],
    );
  } else {
    throw new Error(
      `AUTOREPORTE_AGENT no válido: ${provider}. Usa opencode, claude, codex, cursor o custom.`,
    );
  }

  const configuredArgs = parseArgsList(setting("AUTOREPORTE_AGENT_ARGS", config, ""));
  const argsTemplate = configuredArgs || BUILTIN_ARGS[provider] || [];
  let promptInArgs = false;
  const replacements = {
    "{prompt}": fullPrompt,
    "{role}": role,
    "{title}": title,
    "{session}": sessionId || "",
    "{root}": ROOT,
    "{home}": HOME,
  };
  const tokenPattern = /\{(prompt|role|title|session|root|home)\}/g;
  const args = argsTemplate.map((item) => {
    const raw = String(item);
    if (raw.includes("{prompt}")) promptInArgs = true;
    return raw.replace(tokenPattern, (match) => replacements[match] ?? match);
  });
  return {
    provider,
    command,
    args,
    stdin: promptInArgs ? null : fullPrompt,
  };
}

function spawnAndCapture(command, args, { cwd, env, stdin, timeoutMs, role, log }) {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let stdout = "";
    let stderr = "";
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        stdio: [stdin === null ? "ignore" : "pipe", "pipe", "pipe"],
      });
    } catch (error) {
      log(`[${role}] spawn error: ${error.message}`);
      resolve({ stdout: "", stderr: error.message, code: -1, signal: null, timedOut: false });
      return;
    }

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

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    if (stdin !== null && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(stdin);
    }

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stderr) log(`[${role}] stderr: ${stderr.slice(0, 2000)}`);
      log(
        `[${role}] exit code=${code} signal=${signal} timedOut=${timedOut} bytes=${stdout.length}`,
      );
      resolve({ stdout, stderr, code, signal, timedOut });
    };

    child.on("error", (error) => {
      log(`[${role}] spawn error: ${error.message}`);
      finish(-1, null);
    });
    child.on("exit", (code, signal) => finish(code, signal));
  });
}

export async function runAgent(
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
  const config = loadConfig();
  const invocation = buildInvocation(agent, prompt, title, config, {
    format,
    sessionId,
  });
  return spawnAndCapture(invocation.command, invocation.args, {
    cwd: ROOT,
    env: { ...process.env },
    stdin: invocation.stdin,
    timeoutMs,
    role: agent,
    log,
  });
}

export const runOpencode = runAgent;

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = process.argv.slice(2);
  let role = "reporte-automatico";
  let title = "RIPOR";
  let format = null;
  let sessionId = null;
  let timeoutMs = 240_000;
  const promptParts = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--agent" || arg === "-a") {
      role = args[++i] || role;
    } else if (arg === "--title" || arg === "-t") {
      title = args[++i] || title;
    } else if (arg === "--format") {
      format = args[++i] || null;
    } else if (arg === "--session") {
      sessionId = args[++i] || null;
    } else if (arg === "--timeout") {
      timeoutMs = Number(args[++i]) || timeoutMs;
    } else {
      promptParts.push(arg);
    }
  }
  const prompt = promptParts.join(" ");
  try {
    const result = await runAgent(role, prompt, title, {
      timeoutMs,
      format,
      sessionId,
      log: (message) => process.stderr.write(`${message}\n`),
    });
    if (result.stdout) {
      process.stdout.write(
        result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}\n`,
      );
    }
    if (result.timedOut || result.code !== 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`[${role}] error: ${error.message}\n`);
    process.exitCode = 1;
  }
}
