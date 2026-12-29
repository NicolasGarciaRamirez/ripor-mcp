#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { App, SocketModeReceiver } from "@slack/bolt";
import { loadConfig, messagingProvider } from "./config.mjs";
import {
  editCancelled,
  editProcessing,
  editResult,
  editSummary,
} from "./notify.mjs";
import {
  extractFinalText,
  extractResult,
  firstSessionId,
} from "./result_parser.mjs";
import { runAgent as executeAgent } from "./run_agent.mjs";

const HOME = os.homedir();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = process.env.AUTOREPORTE_STATE || path.join(HOME, ".local/state/ripor-autoreporte");
const PENDING_DIR = path.join(STATE, "pending");
const LOG = path.join(STATE, "logs/slack-bot.log");
const CONFIG = loadConfig();
const processing = new Set();
const CHAT_SESSION_FILE = path.join(STATE, "slack-chat-session.json");
let chatBusy = false;

function log(message) {
  const line = `${new Date().toISOString()} ${message}`;
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
}

function pendingPath(date) {
  return path.join(PENDING_DIR, `${date}.json`);
}

function loadPending(date) {
  const file = pendingPath(date);
  if (!fs.existsSync(file)) return null;
  return { file, data: JSON.parse(fs.readFileSync(file, "utf8")) };
}

function savePending(file, data) {
  data.updated_at = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function parseValue(value) {
  const [date, nonce] = String(value || "").split("|");
  if (!date || !nonce) return null;
  return { date, nonce };
}

function validatePending(data, nonce) {
  if (!data) return "No encontré el pendiente.";
  if (data.nonce !== nonce) {
    return "Este resumen fue reemplazado. Usa el mensaje más reciente.";
  }
  if (data.status !== "pending") {
    return `Este reporte ya está en estado ${data.status}.`;
  }
  return null;
}

async function ephemeral(client, channel, text) {
  try {
    await client.chat.postEphemeral({
      channel,
      user: CONFIG.SLACK_USER_ID,
      text,
    });
  } catch (error) {
    log(`No se pudo enviar mensaje efímero: ${error.message}`);
  }
}

function todayBogota() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function loadChatSession() {
  try {
    if (!fs.existsSync(CHAT_SESSION_FILE)) return "";
    const data = JSON.parse(fs.readFileSync(CHAT_SESSION_FILE, "utf8"));
    return data.sessionId || "";
  } catch {
    return "";
  }
}

function saveChatSession(sessionId) {
  if (!sessionId) return;
  fs.mkdirSync(path.dirname(CHAT_SESSION_FILE), { recursive: true });
  fs.writeFileSync(
    CHAT_SESSION_FILE,
    JSON.stringify(
      { sessionId, updated_at: new Date().toISOString() },
      null,
      2,
    ),
  );
}

function toSlackText(text) {
  return String(text || "")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/__(.+?)__/g, "_$1_")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "<$2|$1>")
    .trim();
}

function splitText(text, limit = 3500) {
  const chunks = [];
  let rest = String(text || "").trim();
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < limit * 0.5) cut = limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function runChatAgent(text) {
  const sessionId = loadChatSession();
  const owner = CONFIG.AUTHOR_NAME || "el usuario";
  const prompt = `Hoy es ${todayBogota()} (America/Bogota). Pregunta de ${owner}: ${text}`;
  let result = await executeAgent("ripor-chat", prompt, "Chat RIPOR Slack", {
    format: "json",
    sessionId: sessionId || null,
    timeoutMs: 300_000,
    log,
  });
  let answer = result.timedOut ? "" : extractFinalText(result.stdout);
  if (!answer && sessionId) {
    log("La sesión de chat falló; creando una nueva.");
    result = await executeAgent("ripor-chat", prompt, "Chat RIPOR Slack", {
      format: "json",
      timeoutMs: 300_000,
      log,
    });
    answer = result.timedOut ? "" : extractFinalText(result.stdout);
  }
  const newSession = firstSessionId(result.stdout);
  if (newSession) saveChatSession(newSession);
  return answer;
}

async function answerChat(client, channel, threadTs, text) {
  if (!text) return;
  if (chatBusy) {
    await client.chat.postMessage({
      channel,
      text: "Estoy procesando otra consulta. Espera un momento.",
      thread_ts: threadTs || undefined,
    });
    return;
  }
  chatBusy = true;
  let loading;
  try {
    loading = await client.chat.postMessage({
      channel,
      text: "Consultando RIPOR…",
      thread_ts: threadTs || undefined,
    });
    const raw = await runChatAgent(text);
    const answer =
      toSlackText(raw) || "No pude obtener respuesta de RIPOR. Intenta de nuevo.";
    const chunks = splitText(answer, 3500);
    await client.chat.update({
      channel,
      ts: loading.ts,
      text: chunks[0],
    });
    for (const chunk of chunks.slice(1)) {
      await client.chat.postMessage({
        channel,
        text: chunk,
        thread_ts: threadTs || undefined,
      });
    }
  } catch (error) {
    log(`chat error: ${error.stack || error.message}`);
    if (loading?.ts) {
      await client.chat
        .update({
          channel,
          ts: loading.ts,
          text: `No pude consultar RIPOR: ${error.message}`,
        })
        .catch(() => {});
    }
  } finally {
    chatBusy = false;
  }
}

async function handleDmMessage({ message, client }) {
  if (!message || message.bot_id || message.subtype) return;
  if (message.user !== CONFIG.SLACK_USER_ID) return;
  if (message.channel_type !== "im") return;
  const text = String(message.text || "").trim();
  if (!text) return;
  await answerChat(client, message.channel, null, text);
}

async function handleMention({ event, client }) {
  if (!event || event.bot_id || event.subtype) return;
  if (event.user !== CONFIG.SLACK_USER_ID) return;
  const text = String(event.text || "")
    .replace(/<@[^>]+>/g, "")
    .trim();
  if (!text) return;
  await answerChat(client, event.channel, event.thread_ts || event.ts, text);
}

async function runAgent(agent, prompt, title) {
  const result = await executeAgent(agent, prompt, title, { log });
  return result.stdout;
}

function resultOrError(output, error) {
  if (error) {
    return {
      ok: false,
      status: "error",
      reason: `No se pudo interpretar el resultado: ${error.message}`,
    };
  }
  return error;
}

async function handleConfirm({ ack, body, client }) {
  await ack();
  const parsed = parseValue(body.actions?.[0]?.value);
  if (!parsed) return;
  if (body.user.id !== CONFIG.SLACK_USER_ID) {
    return ephemeral(client, body.channel.id, "No autorizado.");
  }
  const loaded = loadPending(parsed.date);
  const problem = validatePending(loaded?.data, parsed.nonce);
  if (problem) return ephemeral(client, body.channel.id, problem);
  if (processing.has(parsed.date)) {
    return ephemeral(client, body.channel.id, "Ya se está procesando este reporte.");
  }

  processing.add(parsed.date);
  try {
    await editProcessing(loaded.data, "Procesando confirmación en RIPOR...");
    const prompt = `Pendiente: ${loaded.file}. Confirma y registra el reporte de RIPOR de esta fecha. Revalida y no cambies la descripción. Termina con RESULT_JSON: seguido del JSON en una sola línea.`;
    log(`Confirmación solicitada para ${parsed.date} por ${body.user.id}`);
    const output = await runAgent(
      "reporte-confirmar",
      prompt,
      `Confirmar reporte ${parsed.date}`,
    );
    let result;
    try {
      result = extractResult(output);
    } catch (error) {
      result = resultOrError("", error);
    }

    const data = loaded.data;
    data.status =
      result.ok && result.status === "registered" ? "registered" : "pending";
    data.last_result = result;
    data.history = (data.history || [])
      .slice(-10)
      .concat([
        {
          at: new Date().toISOString(),
          event: `confirm_${result.status || "error"}`,
          message: result.message || "",
          reason: result.reason || "",
        },
      ]);
    savePending(loaded.file, data);
    await editResult(data, result, loaded.file);
    log(
      `Resultado ${parsed.date}: ${result.status || "error"} ${result.message || result.reason || ""}`,
    );
  } finally {
    processing.delete(parsed.date);
  }
}

async function handleCancel({ ack, body, client }) {
  await ack();
  const parsed = parseValue(body.actions?.[0]?.value);
  if (!parsed) return;
  if (body.user.id !== CONFIG.SLACK_USER_ID) {
    return ephemeral(client, body.channel.id, "No autorizado.");
  }
  const loaded = loadPending(parsed.date);
  const problem = validatePending(loaded?.data, parsed.nonce);
  if (problem) return ephemeral(client, body.channel.id, problem);

  const data = loaded.data;
  data.status = "cancelled";
  data.history = (data.history || [])
    .slice(-10)
    .concat([
      {
        at: new Date().toISOString(),
        event: "cancelled",
        by: body.user.id,
      },
    ]);
  savePending(loaded.file, data);
  await editCancelled(data, loaded.file);
  log(`Reporte cancelado para ${parsed.date} por ${body.user.id}`);
}

async function handleEdit({ ack, body, client }) {
  await ack();
  const parsed = parseValue(body.actions?.[0]?.value);
  if (!parsed) return;
  if (body.user.id !== CONFIG.SLACK_USER_ID) {
    return ephemeral(client, body.channel.id, "No autorizado.");
  }
  const loaded = loadPending(parsed.date);
  const problem = validatePending(loaded?.data, parsed.nonce);
  if (problem) return ephemeral(client, body.channel.id, problem);

  const modal = {
    type: "modal",
    callback_id: "ripor_edit_modal",
    private_metadata: JSON.stringify({
      date: parsed.date,
      nonce: parsed.nonce,
      channel: body.channel.id,
    }),
    title: { type: "plain_text", text: "Editar descripción" },
    submit: { type: "plain_text", text: "Guardar" },
    close: { type: "plain_text", text: "Cancelar" },
    blocks: [
      {
        type: "input",
        block_id: "desc_block",
        label: { type: "plain_text", text: "Descripción para RIPOR" },
        element: {
          type: "plain_text_input",
          action_id: "descripcion",
          multiline: true,
          initial_value: loaded.data.description.slice(0, 3000),
          max_length: 3000,
        },
      },
    ],
  };
  await client.views.open({ trigger_id: body.trigger_id, view: modal });
}

async function handleEditSubmit({ ack, body, view, client }) {
  await ack();
  if (body.user.id !== CONFIG.SLACK_USER_ID) {
    return ephemeral(client, CONFIG.SLACK_CHANNEL_ID, "No autorizado.");
  }
  const meta = JSON.parse(view.private_metadata || "{}");
  const loaded = loadPending(meta.date);
  const problem = validatePending(loaded?.data, meta.nonce);
  if (problem) {
    return ephemeral(client, meta.channel || CONFIG.SLACK_CHANNEL_ID, problem);
  }
  const description =
    view.state.values.desc_block.descripcion.value?.trim() || "";
  if (description.length < 50 || description.length > 3000) {
    return ephemeral(
      client,
      meta.channel || CONFIG.SLACK_CHANNEL_ID,
      "La descripción debe tener entre 50 y 3000 caracteres.",
    );
  }

  const editFile = `/tmp/ripor-edit-${meta.date}.txt`;
  fs.writeFileSync(editFile, `${description}\n`, "utf8");
  const prompt = `MODO EDICIÓN. Pendiente: ${loaded.file}. Archivo de edición: ${editFile}. Usa exactamente la descripción del archivo; actualiza la task Azure y vuelve a preparar el reporte. No registres. Termina con RESULT_JSON: seguido del JSON en una sola línea.`;
  log(`Edición solicitada para ${meta.date} por ${body.user.id}`);
  const output = await runAgent(
    "reporte-automatico",
    prompt,
    `Editar reporte ${meta.date}`,
  );
  let result;
  try {
    result = extractResult(output);
  } catch (error) {
    result = resultOrError("", error);
  }

  if (result.ok && result.status === "pending") {
    const data = loaded.data;
    data.description = result.description;
    data.evidence = result.evidence || data.evidence;
    data.hours = result.hours ?? data.hours;
    data.azure_task_id = result.azure_task_id ?? data.azure_task_id;
    data.transport = result.transport ?? data.transport;
    data.edited = true;
    data.status = "pending";
    data.history = (data.history || [])
      .slice(-10)
      .concat([
        {
          at: new Date().toISOString(),
          event: "edited",
        },
      ]);
    savePending(loaded.file, data);
    await editSummary(data, loaded.file);
    await ephemeral(
      client,
      meta.channel || CONFIG.SLACK_CHANNEL_ID,
      "Descripción actualizada. Revisa el mensaje del reporte.",
    );
    log(`Descripción actualizada para ${meta.date}`);
  } else {
    await ephemeral(
      client,
      meta.channel || CONFIG.SLACK_CHANNEL_ID,
      `No se pudo actualizar la descripción: ${result.reason || result.status}`,
    );
    log(
      `Falló la edición de ${meta.date}: ${result.reason || result.status}`,
    );
  }
}

const provider = messagingProvider(CONFIG);
if (provider !== "slack" && provider !== "auto") {
  log(`MESSAGING_PROVIDER=${provider}; el bot de Slack no arranca.`);
  process.exit(0);
}
if (!CONFIG.SLACK_BOT_TOKEN || !CONFIG.SLACK_APP_TOKEN) {
  log("Faltan SLACK_BOT_TOKEN o SLACK_APP_TOKEN.");
  process.exit(1);
}

const receiver = new SocketModeReceiver({
  appToken: CONFIG.SLACK_APP_TOKEN,
  clientPingTimeout: 20000,
  serverPingTimeout: 60000,
  autoReconnectEnabled: true,
});

const app = new App({
  token: CONFIG.SLACK_BOT_TOKEN,
  receiver,
  clientOptions: { timeout: 15000 },
});

app.action("ripor_confirm", handleConfirm);
app.action("ripor_cancel", handleCancel);
app.action("ripor_edit", handleEdit);
app.view("ripor_edit_modal", handleEditSubmit);
app.message(handleDmMessage);
app.event("app_mention", handleMention);
app.error(async (error) => {
  log(`Slack app error: ${error.stack || error.message || error}`);
});

try {
  await app.start();
  log("Slack bot conectado por Socket Mode.");
} catch (error) {
  log(`No se pudo iniciar Slack: ${error.message}`);
  process.exit(1);
}
