#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.mjs";

export { loadConfig };

const API = "https://discord.com/api/v10";

function requireToken(config) {
  if (!config.DISCORD_BOT_TOKEN) {
    throw new Error("Falta DISCORD_BOT_TOKEN en la configuración.");
  }
  return config.DISCORD_BOT_TOKEN;
}

async function discord(config, method, endpoint, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${API}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bot ${requireToken(config)}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Discord ${response.status}: ${text.slice(0, 500)}`);
    }
    return text ? JSON.parse(text) : null;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Discord: timeout de 15s");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function truncate(text, limit) {
  const value = String(text ?? "");
  if (value.length <= limit) return value;
  return value.slice(0, Math.max(0, limit - 1)) + "…";
}

async function sendToChannel(config, channelId, payload) {
  const message = await discord(
    config,
    "POST",
    `/channels/${channelId}/messages`,
    payload,
  );
  return { channelId, messageId: message.id };
}

async function sendToDm(config, payload) {
  const dm = await discord(config, "POST", "/users/@me/channels", {
    recipient_id: config.DISCORD_USER_ID,
  });
  const message = await discord(
    config,
    "POST",
    `/channels/${dm.id}/messages`,
    payload,
  );
  return { channelId: dm.id, messageId: message.id };
}

export async function sendBoth(config, payload) {
  const errors = [];
  let channel = null;
  let dm = null;
  if (config.DISCORD_CHANNEL_ID) {
    try {
      channel = await sendToChannel(config, config.DISCORD_CHANNEL_ID, payload);
    } catch (error) {
      errors.push(`canal: ${error.message}`);
    }
  } else {
    errors.push("Falta DISCORD_CHANNEL_ID");
  }
  if (config.DISCORD_USER_ID) {
    try {
      dm = await sendToDm(config, payload);
    } catch (error) {
      errors.push(`DM: ${error.message}`);
    }
  } else {
    errors.push("Falta DISCORD_USER_ID");
  }
  return { channel, dm, errors };
}

export async function editMessage(config, channelId, messageId, payload) {
  return discord(
    config,
    "PATCH",
    `/channels/${channelId}/messages/${messageId}`,
    payload,
  );
}

export async function editPendingMessages(pending, payload) {
  const config = loadConfig();
  const errors = [];
  const delivery = pending.delivery || {};
  if (
    delivery.provider &&
    delivery.provider !== "discord"
  ) {
    return { errors: [`Proveedor distinto: ${delivery.provider}`] };
  }
  const channelId = delivery.channel_id || config.DISCORD_CHANNEL_ID;
  const channelMessage = delivery.channel_message_id;
  const dmChannel = delivery.dm_channel_id;
  const dmMessage = delivery.dm_message_id;
  if (channelId && channelMessage) {
    try {
      await editMessage(config, channelId, channelMessage, payload);
    } catch (error) {
      errors.push(`canal: ${error.message}`);
    }
  }
  if (dmChannel && dmMessage) {
    try {
      await editMessage(config, dmChannel, dmMessage, payload);
    } catch (error) {
      errors.push(`DM: ${error.message}`);
    }
  }
  return { errors };
}

export function buildSummaryPayload(pending, config = loadConfig()) {
  const mention = config.DISCORD_USER_ID
    ? `<@${config.DISCORD_USER_ID}>`
    : "";
  return {
    content: `${mention} Reporte pendiente de RIPOR para **${pending.date}**. Revisa y confirma.`.trim(),
    embeds: [
      {
        title: `Reporte RIPOR — ${pending.date}`,
        description: truncate(pending.description, 3900),
        color: 0x3498db,
        fields: [
          {
            name: "Horas",
            value: String(pending.hours),
            inline: true,
          },
          {
            name: "Task Azure",
            value: `[#${pending.azure_task_id}](${pending.evidence})`,
            inline: true,
          },
          {
            name: "Evidencia",
            value: pending.evidence,
          },
        ],
        footer: {
          text: "RIPOR no permite editar ni borrar después de guardar. Confirma solo si estás de acuerdo.",
        },
        timestamp: new Date().toISOString(),
      },
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 3,
            label: "Confirmar y guardar",
            custom_id: `confirm|${pending.date}|${pending.nonce}`,
          },
          {
            type: 2,
            style: 1,
            label: "Editar descripción",
            custom_id: `edit|${pending.date}|${pending.nonce}`,
          },
          {
            type: 2,
            style: 4,
            label: "Cancelar",
            custom_id: `cancel|${pending.date}|${pending.nonce}`,
          },
        ],
      },
    ],
  };
}

export function buildResultPayload(pending, result) {
  const registered = result.ok && result.status === "registered";
  const stale = result.status === "stale";
  const title = registered
    ? `Reporte guardado — ${pending.date}`
    : stale
      ? `Reporte desactualizado — ${pending.date}`
      : `No se guardó — ${pending.date}`;
  const description = registered
    ? `${result.message || "Hora guardada exitosamente"}${result.reason ? `\n\nMotivo: ${result.reason}` : ""}`
    : result.reason || result.message || "Error al registrar el reporte.";
  const components = registered
    ? []
    : [
        {
          type: 1,
          components: [
            {
              type: 2,
              style: 3,
              label: "Reintentar",
              custom_id: `confirm|${pending.date}|${pending.nonce}`,
            },
            {
              type: 2,
              style: 1,
              label: "Editar descripción",
              custom_id: `edit|${pending.date}|${pending.nonce}`,
            },
            {
              type: 2,
              style: 4,
              label: "Cancelar",
              custom_id: `cancel|${pending.date}|${pending.nonce}`,
            },
          ],
        },
      ];
  return {
    content: "",
    embeds: [
      {
        title,
        description: truncate(description, 3900),
        color: registered ? 0x2ecc71 : stale ? 0xf1c40f : 0xe74c3c,
        fields: [
          { name: "Horas", value: String(pending.hours), inline: true },
          { name: "Task Azure", value: `#${pending.azure_task_id}`, inline: true },
        ],
        timestamp: new Date().toISOString(),
      },
    ],
    components,
  };
}

export function buildProcessingPayload(pending, text = "Procesando...") {
  return {
    content: "",
    embeds: [
      {
        title: `Procesando — ${pending.date}`,
        description: truncate(text, 3900),
        color: 0x95a5a6,
        timestamp: new Date().toISOString(),
      },
    ],
    components: [],
  };
}

export function buildCancelledPayload(pending) {
  return {
    content: "",
    embeds: [
      {
        title: `Reporte cancelado — ${pending.date}`,
        description: "No se guardó nada en RIPOR.",
        color: 0x95a5a6,
        timestamp: new Date().toISOString(),
      },
    ],
    components: [],
  };
}

export function buildDmCopyPayload(pending, config = loadConfig()) {
  const mention = config.DISCORD_USER_ID
    ? `<@${config.DISCORD_USER_ID}>`
    : "";
  return {
    content: `${mention} Copia informativa del reporte RIPOR de ${pending.date}. Confirma en Slack.`.trim(),
    embeds: [
      {
        title: `Reporte RIPOR — ${pending.date}`,
        description: truncate(pending.description, 3900),
        color: 0x3498db,
        fields: [
          { name: "Horas", value: String(pending.hours), inline: true },
          {
            name: "Task Azure",
            value: `[#${pending.azure_task_id}](${pending.evidence})`,
            inline: true,
          },
          { name: "Evidencia", value: pending.evidence },
        ],
        footer: {
          text: "Copia informativa. Confirma en Slack para guardar en RIPOR.",
        },
        timestamp: new Date().toISOString(),
      },
    ],
    components: [],
  };
}

export function buildDmResultPayload(pending, result) {
  const registered = result.ok && result.status === "registered";
  const stale = result.status === "stale";
  const title = registered
    ? `Reporte guardado — ${pending.date}`
    : stale
      ? `Reporte desactualizado — ${pending.date}`
      : `No se guardó — ${pending.date}`;
  const description = registered
    ? `${result.message || "Hora guardada exitosamente"}${result.reason ? `\n\nMotivo: ${result.reason}` : ""}`
    : result.reason || result.message || "Error al registrar el reporte.";
  return {
    content: "",
    embeds: [
      {
        title,
        description: truncate(description, 3900),
        color: registered ? 0x2ecc71 : stale ? 0xf1c40f : 0xe74c3c,
        fields: [
          { name: "Horas", value: String(pending.hours), inline: true },
          { name: "Task Azure", value: `#${pending.azure_task_id}`, inline: true },
        ],
        timestamp: new Date().toISOString(),
      },
    ],
    components: [],
  };
}

export function buildDmCancelledPayload(pending) {
  return {
    content: "",
    embeds: [
      {
        title: `Reporte cancelado — ${pending.date}`,
        description: "No se guardó nada en RIPOR.",
        color: 0x95a5a6,
        timestamp: new Date().toISOString(),
      },
    ],
    components: [],
  };
}

export async function sendDmCopy(pending, payload = null) {
  const config = loadConfig();
  if (!config.DISCORD_BOT_TOKEN || !config.DISCORD_USER_ID) {
    throw new Error("Falta DISCORD_BOT_TOKEN o DISCORD_USER_ID para la copia al DM.");
  }
  const message = payload || buildDmCopyPayload(pending, config);
  const result = await sendToDm(config, message);
  return {
    channel_id: result.channelId,
    message_id: result.messageId,
    sent_at: new Date().toISOString(),
  };
}

export async function editDmCopy(pending, payload) {
  const config = loadConfig();
  const copy = pending.delivery?.discord_copy;
  if (!copy?.channel_id || !copy?.message_id) {
    return { skipped: true };
  }
  await editMessage(config, copy.channel_id, copy.message_id, payload);
  return { ok: true };
}

export async function editSummary(pending) {
  return editPendingMessages(
    pending,
    buildSummaryPayload(pending, loadConfig()),
  );
}

export async function editResult(pending, result) {
  return editPendingMessages(pending, buildResultPayload(pending, result));
}

export async function editProcessing(pending, text) {
  return editPendingMessages(pending, buildProcessingPayload(pending, text));
}

export async function editCancelled(pending) {
  return editPendingMessages(pending, buildCancelledPayload(pending));
}

export async function sendSummary(pendingPath) {
  const config = loadConfig();
  const pending = JSON.parse(fs.readFileSync(pendingPath, "utf8"));
  if (pending.status !== "pending") {
    throw new Error(`El pendiente está en estado ${pending.status}`);
  }
  const payload = buildSummaryPayload(pending, config);
  const result = await sendBoth(config, payload);
  if (!result.channel && !result.dm) {
    throw new Error(`No se pudo enviar a Discord: ${result.errors.join("; ")}`);
  }
  pending.delivery = {
    provider: "discord",
    channel_id: result.channel?.channelId || null,
    channel_message_id: result.channel?.messageId || null,
    dm_channel_id: result.dm?.channelId || null,
    dm_message_id: result.dm?.messageId || null,
    sent_at: new Date().toISOString(),
  };
  pending.updated_at = new Date().toISOString();
  fs.writeFileSync(pendingPath, JSON.stringify(pending, null, 2));
  console.log(JSON.stringify({ ok: result.errors.length === 0, ...result }));
  return result;
}

export async function sendNotice(text) {
  const config = loadConfig();
  const result = await sendBoth(config, {
    content: truncate(text, 1900),
  });
  if (!result.channel && !result.dm) {
    throw new Error(`No se pudo enviar a Discord: ${result.errors.join("; ")}`);
  }
  console.log(JSON.stringify({ ok: result.errors.length === 0, ...result }));
  return result;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const command = process.argv[2];
  try {
    if (command === "send-summary") {
      await sendSummary(process.argv[3]);
    } else if (command === "notice") {
      await sendNotice(process.argv.slice(3).join(" "));
    } else {
      console.error("Uso: discord_notify.mjs send-summary <pendiente> | notice <texto>");
      process.exit(2);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
