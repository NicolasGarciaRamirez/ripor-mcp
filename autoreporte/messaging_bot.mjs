#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isDiscordConfigured,
  isSlackConfigured,
  loadConfig,
  messagingProvider,
} from "./config.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = loadConfig();
const provider = messagingProvider(CONFIG);
const children = new Map();
let shuttingDown = false;

const scripts = {
  slack: path.join(HERE, "slack_bot.mjs"),
  discord: path.join(HERE, "bot.mjs"),
};

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`);
}

function start(name) {
  if (shuttingDown) return;
  const script = scripts[name];
  if (!script) return;
  const child = spawn(process.execPath, [script], {
    cwd: HERE,
    env: { ...process.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { child, failures: 0, timer: null, name };
  children.set(name, state);
  log(`Iniciando ${name} (pid ${child.pid}).`);

  child.stdout.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));

  let finished = false;
  const handleStop = (code, signal) => {
    if (finished) return;
    finished = true;
    log(`${name} terminó (code=${code}, signal=${signal}).`);
    children.delete(name);
    if (shuttingDown) return;
    state.failures += 1;
    const delay = Math.min(60_000, 5_000 * 2 ** Math.min(state.failures - 1, 4));
    state.timer = setTimeout(() => start(name), delay);
    log(`Reintentando ${name} en ${Math.round(delay / 1000)}s.`);
  };

  child.on("error", (error) => {
    log(`Error al iniciar ${name}: ${error.message}`);
    handleStop(-1, null);
  });
  child.on("exit", handleStop);
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`Recibido ${signal}; deteniendo bots.`);
  for (const state of children.values()) {
    if (state.timer) clearTimeout(state.timer);
    try {
      state.child.kill("SIGTERM");
    } catch {}
  }
  setTimeout(() => process.exit(0), 3000);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

if (provider === "slack") {
  start("slack");
} else if (provider === "discord") {
  start("discord");
} else if (provider === "auto" || provider === "any") {
  const discordReady = isDiscordConfigured(CONFIG);
  const slackReady = isSlackConfigured(CONFIG);
  if (!discordReady && !slackReady) {
    log("No hay proveedores de mensajería configurados (Discord o Slack).");
    process.exit(1);
  }
  if (discordReady) {
    log("Iniciando bot de Discord (reintenta solo si el gateway falla).");
    start("discord");
  }
  if (slackReady) start("slack");
} else {
  log(`MESSAGING_PROVIDER no válido: ${provider}. Usa slack, discord o auto.`);
  process.exit(1);
}

log(`Supervisor de mensajería iniciado con MESSAGING_PROVIDER=${provider}.`);
