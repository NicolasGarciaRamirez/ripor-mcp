#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isConfigured,
  loadConfig,
  messagingProvider,
} from "./config.mjs";
import * as discord from "./discord_notify.mjs";
import * as slack from "./slack_notify.mjs";
import { checkDiscordGateway } from "./gateway.mjs";

function moduleFor(provider) {
  if (provider === "slack") return slack;
  if (provider === "discord") return discord;
  throw new Error(`Proveedor de mensajería no válido: ${provider}`);
}

function configuredProviders(config) {
  const primary = String(config.MESSAGING_PRIMARY || "discord").toLowerCase();
  const fallback = String(config.MESSAGING_FALLBACK || "slack").toLowerCase();
  return { primary, fallback };
}

function providerForPending(pending, config) {
  const delivery = pending.delivery || {};
  if (delivery.provider === "slack" || delivery.provider === "discord") {
    return delivery.provider;
  }
  const chosen = messagingProvider(config);
  if (chosen === "slack" || chosen === "discord") return chosen;
  return configuredProviders(config).primary;
}

function readPending(pendingPath) {
  return JSON.parse(fs.readFileSync(pendingPath, "utf8"));
}

function writePending(pendingPath, pending) {
  pending.updated_at = new Date().toISOString();
  fs.writeFileSync(pendingPath, JSON.stringify(pending, null, 2));
}

function dmCopyEnabled(config) {
  return Boolean(
    config.DISCORD_DM_COPY &&
      config.DISCORD_BOT_TOKEN &&
      config.DISCORD_USER_ID,
  );
}

async function createDmCopy(pendingPath, config) {
  if (!dmCopyEnabled(config)) return;
  const pending = readPending(pendingPath);
  if (pending.delivery?.provider === "discord") return;
  if (pending.delivery?.discord_copy?.message_id) return;
  try {
    const copy = await discord.sendDmCopy(pending);
    pending.delivery = pending.delivery || {};
    pending.delivery.discord_copy = copy;
    writePending(pendingPath, pending);
  } catch (error) {
    console.error(`Copia Discord DM: ${error.message}`);
  }
}

async function syncDmCopy(pending, pendingPath, kind, result = null) {
  const config = loadConfig();
  if (!dmCopyEnabled(config)) return;
  if (pending.delivery?.provider === "discord") return;
  const payload =
    kind === "result"
      ? discord.buildDmResultPayload(pending, result)
      : kind === "cancelled"
        ? discord.buildDmCancelledPayload(pending)
        : discord.buildDmCopyPayload(pending, config);
  try {
    if (pending.delivery?.discord_copy?.message_id) {
      await discord.editDmCopy(pending, payload);
    } else {
      const copy = await discord.sendDmCopy(pending, payload);
      pending.delivery = pending.delivery || {};
      pending.delivery.discord_copy = copy;
    }
    if (pendingPath) writePending(pendingPath, pending);
  } catch (error) {
    console.error(`Copia Discord DM: ${error.message}`);
  }
}

export async function sendSummary(pendingPath) {
  const config = loadConfig();
  const provider = messagingProvider(config);
  let result;
  if (provider === "slack" || provider === "discord") {
    result = await moduleFor(provider).sendSummary(pendingPath);
  } else {
    const { primary, fallback } = configuredProviders(config);
    const errors = [];
    let primaryAvailable = isConfigured(primary, config);
    if (primaryAvailable && primary === "discord") {
      const gateway = await checkDiscordGateway();
      if (!gateway.ok) {
        errors.push(`discord gateway: ${gateway.error}`);
        console.error(`Discord gateway no disponible: ${gateway.error}; usando fallback.`);
        primaryAvailable = false;
      }
    }
    if (primaryAvailable) {
      try {
        result = await moduleFor(primary).sendSummary(pendingPath);
      } catch (error) {
        errors.push(`${primary}: ${error.message}`);
      }
    } else if (!errors.length) {
      errors.push(`${primary}: no configurado`);
    }
    if (!result && isConfigured(fallback, config)) {
      try {
        result = await moduleFor(fallback).sendSummary(pendingPath);
      } catch (error) {
        errors.push(`${fallback}: ${error.message}`);
      }
    } else if (!result) {
      errors.push(`${fallback}: no configurado`);
    }
    if (!result) {
      throw new Error(`No se pudo enviar el resumen: ${errors.join("; ")}`);
    }
  }
  await createDmCopy(pendingPath, config);
  return result;
}

export async function sendNotice(text) {
  const config = loadConfig();
  const provider = messagingProvider(config);
  if (provider === "slack" || provider === "discord") {
    return moduleFor(provider).sendNotice(text);
  }
  const { primary, fallback } = configuredProviders(config);
  const errors = [];
  let primaryAvailable = isConfigured(primary, config);
  if (primaryAvailable && primary === "discord") {
    const gateway = await checkDiscordGateway();
    if (!gateway.ok) {
      errors.push(`discord gateway: ${gateway.error}`);
      console.error(`Discord gateway no disponible: ${gateway.error}; usando fallback.`);
      primaryAvailable = false;
    }
  }
  if (primaryAvailable) {
    try {
      return await moduleFor(primary).sendNotice(text);
    } catch (error) {
      errors.push(`${primary}: ${error.message}`);
    }
  } else if (!errors.length) {
    errors.push(`${primary}: no configurado`);
  }
  if (isConfigured(fallback, config)) {
    try {
      return await moduleFor(fallback).sendNotice(text);
    } catch (error) {
      errors.push(`${fallback}: ${error.message}`);
    }
  } else {
    errors.push(`${fallback}: no configurado`);
  }
  throw new Error(`No se pudo enviar el aviso: ${errors.join("; ")}`);
}

export async function sendNoticeForPending(pending, text) {
  const config = loadConfig();
  const provider = moduleFor(providerForPending(pending, config));
  try {
    return await provider.sendNotice(text);
  } catch (error) {
    if (messagingProvider(config) === "auto") {
      return sendNotice(text);
    }
    throw error;
  }
}

function pendingModule(pending) {
  const config = loadConfig();
  return moduleFor(providerForPending(pending, config));
}

export async function editSummary(pending, pendingPath = null) {
  const result = await pendingModule(pending).editSummary(pending);
  await syncDmCopy(pending, pendingPath, "summary");
  return result;
}

export async function editResult(pending, result, pendingPath = null) {
  const output = await pendingModule(pending).editResult(pending, result);
  await syncDmCopy(pending, pendingPath, "result", result);
  return output;
}

export async function editProcessing(pending, text) {
  return pendingModule(pending).editProcessing(pending, text);
}

export async function editCancelled(pending, pendingPath = null) {
  const output = await pendingModule(pending).editCancelled(pending);
  await syncDmCopy(pending, pendingPath, "cancelled");
  return output;
}

export async function editPendingMessages(pending, payloadPayload) {
  const provider = pendingModule(pending);
  if (typeof provider.editPendingMessages === "function") {
    return provider.editPendingMessages(pending, payloadPayload);
  }
  throw new Error("El proveedor no implementa edición de mensajes.");
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const command = process.argv[2];
  try {
    if (command === "send-summary") {
      await sendSummary(process.argv[3]);
    } else if (command === "edit-summary") {
      const pending = JSON.parse(
        fs.readFileSync(process.argv[3], "utf8"),
      );
      const result = await editSummary(pending, process.argv[3]);
      console.log(JSON.stringify(result));
      if (result?.errors?.length) process.exit(1);
    } else if (command === "notice") {
      await sendNotice(process.argv.slice(3).join(" "));
    } else if (command === "notice-pending") {
      const pending = JSON.parse(
        fs.readFileSync(process.argv[3], "utf8"),
      );
      const text = process.argv.slice(4).join(" ");
      const result = await sendNoticeForPending(pending, text);
      console.log(JSON.stringify(result));
    } else {
      console.error("Uso: notify.mjs send-summary <pendiente> | edit-summary <pendiente> | notice-pending <pendiente> <texto> | notice <texto>");
      process.exit(2);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
