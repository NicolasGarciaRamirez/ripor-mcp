import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOME = os.homedir();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_CONFIG = path.resolve(HERE, "..", "autoreporte.env");

export const CONFIG_PATH =
  process.env.AUTOREPORTE_ENV ||
  (fs.existsSync(LOCAL_CONFIG)
    ? LOCAL_CONFIG
    : path.join(HOME, ".config/ripor-autoreporte/autoreporte.env"));

export function loadEnv(file) {
  const data = {};
  if (!fs.existsSync(file)) return data;
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice(7);
    const index = line.indexOf("=");
    if (index < 0) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if (
      value.length >= 2 &&
      (value[0] === '"' || value[0] === "'") &&
      value[0] === value[value.length - 1]
    ) {
      value = value.slice(1, -1);
    }
    data[key] = value;
  }
  return data;
}

export function loadConfig() {
  return loadEnv(CONFIG_PATH);
}

export function setting(key, config = loadConfig(), fallback = "") {
  const envValue = process.env[key];
  if (envValue !== undefined && envValue !== "") return envValue;
  const configValue = config[key];
  if (configValue !== undefined && configValue !== "") return configValue;
  return fallback;
}

export function agentProvider(config = loadConfig()) {
  return String(setting("AUTOREPORTE_AGENT", config, "opencode")).toLowerCase();
}

export function messagingProvider(config = loadConfig()) {
  return String(setting("MESSAGING_PROVIDER", config, "discord")).toLowerCase();
}

export function isSlackConfigured(config = loadConfig()) {
  return Boolean(
    config.SLACK_BOT_TOKEN &&
      config.SLACK_APP_TOKEN &&
      config.SLACK_CHANNEL_ID &&
      config.SLACK_USER_ID,
  );
}

export function isDiscordConfigured(config = loadConfig()) {
  return Boolean(
    config.DISCORD_BOT_TOKEN &&
      config.DISCORD_CHANNEL_ID &&
      config.DISCORD_USER_ID,
  );
}

export function isConfigured(provider, config = loadConfig()) {
  if (provider === "slack") return isSlackConfigured(config);
  if (provider === "discord") return isDiscordConfigured(config);
  return false;
}
