#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebClient } from "@slack/web-api";
import { loadConfig } from "./config.mjs";

export { loadConfig };

function truncate(text, limit) {
  const value = String(text ?? "");
  if (value.length <= limit) return value;
  return value.slice(0, Math.max(0, limit - 1)) + "…";
}

function clientFor(config) {
  if (!config.SLACK_BOT_TOKEN) {
    throw new Error("Falta SLACK_BOT_TOKEN en la configuración.");
  }
  return new WebClient(config.SLACK_BOT_TOKEN, { timeout: 15000 });
}

async function postToChannel(client, channel, payload) {
  const response = await client.chat.postMessage({ channel, ...payload });
  if (!response.ok) {
    throw new Error(`Slack chat.postMessage: ${response.error || "error"}`);
  }
  return { channel, ts: response.ts };
}

async function postToDm(client, userId, payload) {
  const opened = await client.conversations.open({ users: userId });
  if (!opened.ok || !opened.channel?.id) {
    throw new Error(`Slack conversations.open: ${opened.error || "error"}`);
  }
  const channel = opened.channel.id;
  const response = await client.chat.postMessage({ channel, ...payload });
  if (!response.ok) {
    throw new Error(`Slack chat.postMessage: ${response.error || "error"}`);
  }
  return { channel, ts: response.ts };
}

export async function sendBoth(config, payload) {
  const errors = [];
  let channel = null;
  let dm = null;
  const client = clientFor(config);
  if (config.SLACK_CHANNEL_ID) {
    try {
      channel = await postToChannel(client, config.SLACK_CHANNEL_ID, payload);
    } catch (error) {
      errors.push(`canal: ${error.message}`);
    }
  } else {
    errors.push("Falta SLACK_CHANNEL_ID");
  }
  if (config.SLACK_USER_ID) {
    try {
      dm = await postToDm(client, config.SLACK_USER_ID, payload);
    } catch (error) {
      errors.push(`DM: ${error.message}`);
    }
  } else {
    errors.push("Falta SLACK_USER_ID");
  }
  return { channel, dm, errors };
}

export function buildSummaryPayload(pending, config = loadConfig()) {
  const taskLink = `<${pending.evidence}|#${pending.azure_task_id}>`;
  return {
    text: `Reporte pendiente de RIPOR para ${pending.date}. Revisa y confirma.`,
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: truncate(`Reporte RIPOR — ${pending.date}`, 150),
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: truncate(pending.description, 2900),
        },
      },
      {
        type: "section",
        fields: [
          { type: "mrkdwn", text: `*Horas:*\n${pending.hours}` },
          { type: "mrkdwn", text: `*Task Azure:*\n${taskLink}` },
        ],
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Evidencia:*\n${pending.evidence}`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: "RIPOR no permite editar ni borrar después de guardar. Confirma solo si estás de acuerdo.",
          },
        ],
      },
      {
        type: "actions",
        block_id: "ripor_actions",
        elements: [
          {
            type: "button",
            text: { type: "plain_text", text: "Confirmar y guardar" },
            style: "primary",
            action_id: "ripor_confirm",
            value: `${pending.date}|${pending.nonce}`,
          },
          {
            type: "button",
            text: { type: "plain_text", text: "Editar descripción" },
            action_id: "ripor_edit",
            value: `${pending.date}|${pending.nonce}`,
          },
          {
            type: "button",
            text: { type: "plain_text", text: "Cancelar" },
            style: "danger",
            action_id: "ripor_cancel",
            value: `${pending.date}|${pending.nonce}`,
          },
        ],
      },
    ],
  };
}

function resultBlocks(pending, result) {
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
  const blocks = [
    {
      type: "header",
      text: { type: "plain_text", text: truncate(title, 150) },
    },
    {
      type: "section",
      text: { type: "mrkdwn", text: truncate(description, 2900) },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Horas:*\n${pending.hours}` },
        { type: "mrkdwn", text: `*Task Azure:*\n#${pending.azure_task_id}` },
      ],
    },
  ];
  if (!registered) {
    blocks.push({
      type: "actions",
      block_id: "ripor_actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "Reintentar" },
          style: "primary",
          action_id: "ripor_confirm",
          value: `${pending.date}|${pending.nonce}`,
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Editar descripción" },
          action_id: "ripor_edit",
          value: `${pending.date}|${pending.nonce}`,
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Cancelar" },
          style: "danger",
          action_id: "ripor_cancel",
          value: `${pending.date}|${pending.nonce}`,
        },
      ],
    });
  }
  return blocks;
}

export function buildResultPayload(pending, result) {
  return {
    text: `Resultado del reporte ${pending.date}`,
    blocks: resultBlocks(pending, result),
  };
}

export function buildProcessingPayload(pending, text = "Procesando...") {
  return {
    text: `Procesando reporte ${pending.date}`,
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: truncate(`Procesando — ${pending.date}`, 150),
        },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: truncate(text, 2900) },
      },
    ],
  };
}

export function buildCancelledPayload(pending) {
  return {
    text: `Reporte cancelado ${pending.date}`,
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: truncate(`Reporte cancelado — ${pending.date}`, 150),
        },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: "No se guardó nada en RIPOR." },
      },
    ],
  };
}

export async function editPendingMessages(pending, payload) {
  const config = loadConfig();
  const errors = [];
  const delivery = pending.delivery || {};
  if (delivery.provider && delivery.provider !== "slack") {
    return { errors: [`Proveedor distinto: ${delivery.provider}`] };
  }
  const client = clientFor(config);
  const targets = [];
  if (delivery.channel && delivery.channel_ts) {
    targets.push({ channel: delivery.channel, ts: delivery.channel_ts });
  }
  if (delivery.dm_channel && delivery.dm_ts) {
    targets.push({ channel: delivery.dm_channel, ts: delivery.dm_ts });
  }
  for (const target of targets) {
    try {
      const response = await client.chat.update({
        channel: target.channel,
        ts: target.ts,
        ...payload,
      });
      if (!response.ok) {
        errors.push(`chat.update ${target.channel}: ${response.error || "error"}`);
      }
    } catch (error) {
      errors.push(`chat.update ${target.channel}: ${error.message}`);
    }
  }
  return { errors };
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
    throw new Error(`No se pudo enviar a Slack: ${result.errors.join("; ")}`);
  }
  pending.delivery = {
    provider: "slack",
    channel: result.channel?.channel || null,
    channel_ts: result.channel?.ts || null,
    dm_channel: result.dm?.channel || null,
    dm_ts: result.dm?.ts || null,
    sent_at: new Date().toISOString(),
  };
  pending.updated_at = new Date().toISOString();
  fs.writeFileSync(pendingPath, JSON.stringify(pending, null, 2));
  console.log(JSON.stringify({ ok: result.errors.length === 0, ...result }));
  return result;
}

export async function sendToChannel(pendingPath) {
  const config = loadConfig();
  const pending = JSON.parse(fs.readFileSync(pendingPath, "utf8"));
  if (pending.status !== "pending") {
    throw new Error(`El pendiente está en estado ${pending.status}`);
  }
  if (!config.SLACK_CHANNEL_ID) {
    throw new Error("Falta SLACK_CHANNEL_ID.");
  }
  const client = clientFor(config);
  const payload = buildSummaryPayload(pending, config);
  const result = await postToChannel(client, config.SLACK_CHANNEL_ID, payload);
  pending.delivery = pending.delivery || { provider: "slack" };
  pending.delivery.provider = "slack";
  pending.delivery.channel = result.channel;
  pending.delivery.channel_ts = result.ts;
  pending.delivery.sent_at =
    pending.delivery.sent_at || new Date().toISOString();
  pending.updated_at = new Date().toISOString();
  fs.writeFileSync(pendingPath, JSON.stringify(pending, null, 2));
  console.log(JSON.stringify({ ok: true, channel: result }));
  return result;
}

export async function sendNotice(text) {
  const config = loadConfig();
  const payload = {
    text: truncate(text, 2900),
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: truncate(text, 2900) },
      },
    ],
  };
  const result = await sendBoth(config, payload);
  if (!result.channel && !result.dm) {
    throw new Error(`No se pudo enviar a Slack: ${result.errors.join("; ")}`);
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
    } else if (command === "send-channel") {
      await sendToChannel(process.argv[3]);
    } else if (command === "notice") {
      await sendNotice(process.argv.slice(3).join(" "));
    } else {
      console.error("Uso: slack_notify.mjs send-summary <pendiente> | send-channel <pendiente> | notice <texto>");
      process.exit(2);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
