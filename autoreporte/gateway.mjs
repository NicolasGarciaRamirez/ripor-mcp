import fs from "node:fs";
import tls from "node:tls";

const HOST = "gateway.discord.gg";
const CA_BUNDLE =
  process.env.NODE_EXTRA_CA_CERTS || "/etc/ssl/certs/ca-certificates.crt";

export async function checkDiscordGateway({ timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let socket = null;

    const finish = (ok, error = "") => {
      if (settled) return;
      settled = true;
      try {
        socket?.destroy();
      } catch {}
      resolve({ ok, error });
    };

    try {
      const options = {
        host: HOST,
        servername: HOST,
        port: 443,
        rejectUnauthorized: true,
      };
      if (fs.existsSync(CA_BUNDLE)) {
        options.ca = fs.readFileSync(CA_BUNDLE);
      }
      socket = tls.connect(options, () => finish(true));
    } catch (error) {
      finish(false, error.message);
      return;
    }

    socket.setTimeout(timeoutMs, () => {
      finish(false, `timeout ${timeoutMs}ms`);
    });
    socket.on("error", (error) => finish(false, error.message));
  });
}
