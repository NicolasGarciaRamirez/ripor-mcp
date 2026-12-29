#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  ActionRowBuilder,
  Client,
  GatewayIntentBits,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { loadConfig } from "./discord_notify.mjs";
import {
  editCancelled,
  editProcessing,
  editResult,
  editSummary,
} from "./notify.mjs";
import { extractResult } from "./result_parser.mjs";
import { runAgent as executeAgent } from "./run_agent.mjs";

const HOME = os.homedir();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = process.env.AUTOREPORTE_STATE || path.join(HOME, ".local/state/ripor-autoreporte");
const PENDING_DIR = path.join(STATE, "pending");
const LOG = path.join(STATE, "logs/bot.log");
const CONFIG = loadConfig();

function log(message) {
  const line = `${new Date().toISOString()} ${message}`;
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
}

function parseCustomId(customId) {
  const [action, date, nonce] = String(customId || "").split("|");
  if (!action || !date || !nonce) return null;
  return { action, date, nonce };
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

function authorized(interaction) {
  return interaction.user.id === CONFIG.DISCORD_USER_ID;
}

async function deny(interaction, text) {
  const payload = { content: text, flags: MessageFlags.Ephemeral };
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload);
    } else {
      await interaction.reply(payload);
    }
  } catch (error) {
    log(`No se pudo responder al usuario: ${error.message}`);
  }
}

async function runAgent(agent, prompt, title) {
  const result = await executeAgent(agent, prompt, title, { log });
  return result.stdout;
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

async function handleConfirm(interaction, parsed) {
  const loaded = loadPending(parsed.date);
  const problem = validatePending(loaded?.data, parsed.nonce);
  if (problem) return deny(interaction, problem);

  await interaction.deferUpdate();
  await editProcessing(loaded.data, "Procesando confirmación en RIPOR...");
  const prompt = `Pendiente: ${loaded.file}. Confirma y registra el reporte de RIPOR de esta fecha. Revalida y no cambies la descripción. Termina con RESULT_JSON: seguido del JSON en una sola línea.`;
  log(`Confirmación solicitada para ${parsed.date} por ${interaction.user.id}`);
  const output = await runAgent(
    "reporte-confirmar",
    prompt,
    `Confirmar reporte ${parsed.date}`,
  );

  let result;
  try {
    result = extractResult(output);
  } catch (error) {
    result = {
      ok: false,
      status: "error",
      reason: `No se pudo interpretar el resultado del agente: ${error.message}`,
    };
  }

  const data = loaded.data;
  if (result.ok && result.status === "registered") {
    data.status = "registered";
  } else {
    data.status = "pending";
  }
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
}

async function handleEdit(interaction, parsed) {
  const loaded = loadPending(parsed.date);
  const problem = validatePending(loaded?.data, parsed.nonce);
  if (problem) return deny(interaction, problem);

  const modal = new ModalBuilder()
    .setCustomId(`editmodal|${parsed.date}|${parsed.nonce}`)
    .setTitle(`Editar descripción — ${parsed.date}`);
  const input = new TextInputBuilder()
    .setCustomId("descripcion")
    .setLabel("Descripción para RIPOR")
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(50)
    .setMaxLength(3500)
    .setRequired(true)
    .setValue(loaded.data.description.slice(0, 3500));
  modal.addComponents(new ActionRowBuilder().addComponents(input));
  await interaction.showModal(modal);
}

async function handleModal(interaction, parsed) {
  const loaded = loadPending(parsed.date);
  const problem = validatePending(loaded?.data, parsed.nonce);
  if (problem) return deny(interaction, problem);

  const description = interaction.fields
    .getTextInputValue("descripcion")
    .trim();
  if (description.length < 50 || description.length > 3500) {
    return deny(
      interaction,
      "La descripción debe tener entre 50 y 3500 caracteres.",
    );
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const editFile = `/tmp/ripor-edit-${parsed.date}.txt`;
  fs.writeFileSync(editFile, `${description}\n`, "utf8");
  const prompt = `MODO EDICIÓN. Pendiente: ${loaded.file}. Archivo de edición: ${editFile}. Usa exactamente la descripción del archivo; actualiza la task Azure y vuelve a preparar el reporte. No registres. Termina con RESULT_JSON: seguido del JSON en una sola línea.`;
  log(`Edición solicitada para ${parsed.date} por ${interaction.user.id}`);
  const output = await runAgent(
    "reporte-automatico",
    prompt,
    `Editar reporte ${parsed.date}`,
  );

  let result;
  try {
    result = extractResult(output);
  } catch (error) {
    result = {
      ok: false,
      status: "error",
      reason: `No se pudo interpretar el resultado del agente: ${error.message}`,
    };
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
          description_hash: createHash("sha256")
            .update(data.description)
            .digest("hex")
            .slice(0, 12),
        },
      ]);
    savePending(loaded.file, data);
    await editSummary(data, loaded.file);
    await interaction.editReply({
      content: "Descripción actualizada. Revisa el mensaje del reporte.",
    });
    log(`Descripción actualizada para ${parsed.date}`);
  } else {
    log(
      `Falló la edición de ${parsed.date}: ${result.reason || result.status}`,
    );
    await interaction.editReply({
      content: `No se pudo actualizar la descripción: ${result.reason || result.status}`,
    });
  }
}

async function handleCancel(interaction, parsed) {
  const loaded = loadPending(parsed.date);
  const problem = validatePending(loaded?.data, parsed.nonce);
  if (problem) return deny(interaction, problem);

  await interaction.deferUpdate();
  const data = loaded.data;
  data.status = "cancelled";
  data.history = (data.history || [])
    .slice(-10)
    .concat([
      {
        at: new Date().toISOString(),
        event: "cancelled",
        by: interaction.user.id,
      },
    ]);
  savePending(loaded.file, data);
  await editCancelled(data, loaded.file);
  log(`Reporte cancelado para ${parsed.date} por ${interaction.user.id}`);
}

if (!CONFIG.DISCORD_BOT_TOKEN || !CONFIG.DISCORD_CHANNEL_ID || !CONFIG.DISCORD_USER_ID) {
  log("Faltan DISCORD_BOT_TOKEN, DISCORD_CHANNEL_ID o DISCORD_USER_ID.");
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.DirectMessages],
});

client.once("ready", () => {
  log(`Bot conectado como ${client.user?.tag || "desconocido"}.`);
});

client.on("error", (error) => {
  log(`client error: ${error?.stack || error}`);
});

client.on("shardError", (error, shardId) => {
  log(`shard ${shardId} error: ${error?.stack || error}`);
});

client.on("shardDisconnect", (event, shardId) => {
  log(`shard ${shardId} desconectado (code=${event?.code ?? "?"}).`);
});

client.on("shardReconnecting", (shardId) => {
  log(`shard ${shardId} reconectando.`);
});

client.on("shardResume", (shardId, replayed) => {
  log(`shard ${shardId} reanudado (${replayed} eventos).`);
});

let reconnecting = false;

async function reconnect(reason) {
  if (reconnecting) return;
  reconnecting = true;
  log(`Reconectando bot de Discord: ${reason}`);
  try {
    client.destroy();
  } catch {}
  try {
    await client.login(CONFIG.DISCORD_BOT_TOKEN);
  } catch (error) {
    log(`No se pudo reconectar a Discord: ${error.message}`);
    process.exit(1);
  } finally {
    reconnecting = false;
  }
}

client.on("invalidated", () => {
  reconnect("sesión invalidada").catch(() => {});
});

let unhealthyChecks = 0;
setInterval(() => {
  const ready = client.isReady() && client.ws.status === 0;
  const ping = client.ws.ping;
  if (ready && Number.isFinite(ping) && ping >= 0) {
    unhealthyChecks = 0;
    return;
  }
  unhealthyChecks += 1;
  log(
    `Gateway de Discord no saludable (ready=${ready}, status=${client.ws.status}, ping=${ping}); chequeo ${unhealthyChecks}/3.`,
  );
  if (unhealthyChecks >= 3) {
    unhealthyChecks = 0;
    reconnect("watchdog de gateway").catch(() => {});
  }
}, 60_000);

client.on("interactionCreate", async (interaction) => {
  log(
    `Interacción recibida: tipo=${interaction.type} id=${interaction.customId || interaction.commandName || "-"} usuario=${interaction.user?.id || "?"}`,
  );
  try {
    if (!authorized(interaction)) {
      return deny(interaction, "No autorizado.");
    }
    if (interaction.isButton()) {
      const parsed = parseCustomId(interaction.customId);
      if (!parsed) return;
      if (parsed.action === "confirm") return handleConfirm(interaction, parsed);
      if (parsed.action === "edit") return handleEdit(interaction, parsed);
      if (parsed.action === "cancel") return handleCancel(interaction, parsed);
      return;
    }
    if (interaction.isModalSubmit()) {
      const parsed = parseCustomId(interaction.customId);
      if (!parsed || parsed.action !== "editmodal") return;
      return handleModal(interaction, parsed);
    }
  } catch (error) {
    log(`interactionCreate error: ${error.stack || error.message}`);
    await deny(interaction, "Error interno. Revisa el log del bot.");
  }
});

process.on("unhandledRejection", (error) => {
  log(`unhandledRejection: ${error?.stack || error}`);
});

client.login(CONFIG.DISCORD_BOT_TOKEN).catch((error) => {
  log(`No se pudo iniciar sesión en Discord: ${error.message}`);
  process.exit(1);
});
