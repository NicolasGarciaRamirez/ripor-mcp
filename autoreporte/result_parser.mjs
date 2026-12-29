export function extractResult(text) {
  const clean = String(text || "").replace(/\x1b\[[0-9;]*m/g, "");
  const marker = "RESULT_JSON:";
  const index = clean.lastIndexOf(marker);
  if (index < 0) {
    throw new Error("No se encontró RESULT_JSON en la salida del agente.");
  }
  const rest = clean.slice(index + marker.length);
  const start = rest.indexOf("{");
  if (start < 0) {
    throw new Error("No se encontró el JSON del resultado.");
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < rest.length; i += 1) {
    const char = rest[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return JSON.parse(rest.slice(start, i + 1));
      }
    }
  }
  throw new Error("El JSON del resultado quedó incompleto.");
}

export function extractFinalText(jsonl) {
  let final = "";
  let sawJson = false;
  for (const line of String(jsonl || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      sawJson = true;
      const part = event.part;
      if (part?.type === "text" && part.text) {
        final = part.text;
      }
    } catch {}
  }
  if (final) return final.trim();
  if (sawJson) return "";
  return String(jsonl || "")
    .replace(/\x1b\[[0-9;]*m/g, "")
    .trim();
}

export function firstSessionId(jsonl) {
  for (const line of String(jsonl || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event.sessionID) return event.sessionID;
      if (event.part?.sessionID) return event.part.sessionID;
    } catch {}
  }
  return "";
}
