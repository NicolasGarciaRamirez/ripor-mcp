#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkDiscordGateway } from "./gateway.mjs";
import {
  isDiscordConfigured,
  isSlackConfigured,
  loadConfig,
  messagingProvider,
} from "./config.mjs";

const HOME = os.homedir();
const config = loadConfig();
const provider = messagingProvider(config);
const results = [];

function add(name, ok, detail = "", required = true) {
  results.push({ name, ok: Boolean(ok), detail, required });
}

const opencode = process.env.OPENCODE_BIN || path.join(HOME, ".opencode/bin/opencode");
add("opencode", fs.existsSync(opencode), opencode);

const riporSession = path.join(HOME, ".config/ripor-mcp/session.json");
add("sesion RIPOR", fs.existsSync(riporSession), riporSession);

async function checkAzure() {
  if (!config.AZURE_DEVOPS_PAT) {
    add("Azure token", false, "falta AZURE_DEVOPS_PAT");
    add("Azure Code (Read)", false, "falta AZURE_DEVOPS_PAT");
    return;
  }
  const org = config.AZURE_ORG || "Linktic";
  const project = config.AZURE_PROJECT || "384 - CORE FIDUPREVISORA";
  const encoded = encodeURIComponent(project);
  const auth = Buffer.from(`:${config.AZURE_DEVOPS_PAT}`).toString("base64");
  try {
    const response = await fetch(
      `https://dev.azure.com/${org}/_apis/connectionData?api-version=7.0-preview`,
      { headers: { Authorization: `Basic ${auth}` } },
    );
    const body = await response.json();
    const user = body.authenticatedUser || {};
    add(
      "Azure token",
      response.ok,
      response.ok
        ? `${user.providerDisplayName || user.id || "ok"}`
        : `HTTP ${response.status}`,
    );
  } catch (error) {
    add("Azure token", false, error.message);
  }
  try {
    const response = await fetch(
      `https://dev.azure.com/${org}/${encoded}/_apis/git/repositories?api-version=7.0`,
      { headers: { Authorization: `Basic ${auth}` } },
    );
    add(
      "Azure Code (Read)",
      response.ok,
      response.ok ? "PRs habilitados" : `HTTP ${response.status}: falta scope Code (Read)`,
    );
  } catch (error) {
    add("Azure Code (Read)", false, error.message);
  }
}

async function checkSlack(required) {
  if (!config.SLACK_BOT_TOKEN) {
    add("Slack token", false, "falta SLACK_BOT_TOKEN", required);
  } else {
    try {
      const response = await fetch("https://slack.com/api/auth.test", {
        method: "POST",
        headers: { Authorization: `Bearer ${config.SLACK_BOT_TOKEN}` },
      });
      const body = await response.json();
      add(
        "Slack token",
        response.ok && body.ok,
        body.ok
          ? `${body.user || "bot"} @ ${body.team || "workspace"}`
          : body.error || `HTTP ${response.status}`,
        required,
      );
    } catch (error) {
      add("Slack token", false, error.message, required);
    }
  }
  add(
    "Slack app token",
    /^xapp-/.test(config.SLACK_APP_TOKEN || ""),
    config.SLACK_APP_TOKEN ? "xapp- presente" : "falta SLACK_APP_TOKEN",
    required,
  );
  add(
    "Slack channel ID",
    Boolean(config.SLACK_CHANNEL_ID),
    config.SLACK_CHANNEL_ID || "falta SLACK_CHANNEL_ID",
    required,
  );
  add(
    "Slack user ID",
    Boolean(config.SLACK_USER_ID),
    config.SLACK_USER_ID || "falta SLACK_USER_ID",
    required,
  );
}

async function checkDiscord(required) {
  if (!config.DISCORD_BOT_TOKEN) {
    add("Discord token", false, "falta DISCORD_BOT_TOKEN", required);
  } else {
    try {
      const response = await fetch("https://discord.com/api/v10/users/@me", {
        headers: { Authorization: `Bot ${config.DISCORD_BOT_TOKEN}` },
      });
      const body = await response.json();
      add(
        "Discord token",
        response.ok,
        response.ok
          ? `bot ${body.username}#${body.discriminator || "0"}`
          : `HTTP ${response.status}`,
        required,
      );
    } catch (error) {
      add("Discord token", false, error.message, required);
    }
  }
  add(
    "Discord channel ID",
    Boolean(config.DISCORD_CHANNEL_ID),
    config.DISCORD_CHANNEL_ID || "falta DISCORD_CHANNEL_ID",
    required,
  );
  add(
    "Discord user ID",
    Boolean(config.DISCORD_USER_ID),
    config.DISCORD_USER_ID || "falta DISCORD_USER_ID",
    required,
  );
}

await checkAzure();

if (provider === "slack") {
  await checkSlack(true);
  add(
    "Proveedor de mensajeria",
    isSlackConfigured(config),
    "MESSAGING_PROVIDER=slack",
  );
} else if (provider === "discord") {
  await checkDiscord(true);
  const gateway = await checkDiscordGateway();
  add("Discord gateway", gateway.ok, gateway.ok ? "TLS OK" : gateway.error);
  add(
    "Proveedor de mensajeria",
    isDiscordConfigured(config),
    "MESSAGING_PROVIDER=discord",
  );
} else if (provider === "auto") {
  await checkSlack(false);
  await checkDiscord(false);
  const gateway = await checkDiscordGateway();
  add(
    "Discord gateway",
    gateway.ok,
    gateway.ok ? "TLS OK" : gateway.error,
    !isSlackConfigured(config),
  );
  add(
    "Proveedor de mensajeria",
    isSlackConfigured(config) || isDiscordConfigured(config),
    `auto: ${config.MESSAGING_PRIMARY || "discord"} -> ${config.MESSAGING_FALLBACK || "slack"}`,
  );
} else {
  add("Proveedor de mensajeria", false, `MESSAGING_PROVIDER no valido: ${provider}`);
}

for (const item of results) {
  console.log(`${item.ok ? "OK " : "NO "} ${item.name}: ${item.detail}`);
}

const missing = results
  .filter((item) => item.required && !item.ok)
  .map((item) => item.name);

if (missing.length) {
  console.log(`\nPendiente: ${missing.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("\nConfiguracion completa.");
}
