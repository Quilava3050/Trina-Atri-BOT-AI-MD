import axios from "axios";
import { fileTypeFromBuffer } from "file-type";

const API_URL = "https://api.botcahx.eu.org/api/maker/canvas-fakeFf";
const MIN_LOBBY = 1;
const MAX_LOBBY = 45;

const getApiError = data => {
  try {
    const parsed = JSON.parse(Buffer.from(data).toString("utf8"));
    return parsed.message || parsed.error || "API gagal membuat gambar Fake FF.";
  } catch {
    return "API gagal membuat gambar Fake FF.";
  }
};

const getImageUrl = data => {
  try {
    const parsed = JSON.parse(Buffer.from(data).toString("utf8"));
    const candidates = [
      parsed.result,
      parsed.url,
      parsed.image,
      parsed.data?.result,
      parsed.data?.url,
      parsed.data?.image
    ];
    return candidates.find(value => typeof value === "string" && /^https?:\/\//i.test(value));
  } catch {
    return null;
  }
};

const handler = async (m, { sock, text, command, reply, usedPrefix }) => {
  const [username, lobbyInput] = (text || "").trim().split(/\s+/);
  if (!username) {
    return reply(
      `Cara penggunaan:\n` +
      `• ${usedPrefix + command} username — lobby acak\n` +
      `• ${usedPrefix + command} username acak\n` +
      `• ${usedPrefix + command} username 1-45\n\n` +
      `Contoh: ${usedPrefix + command} dhieka 10`
    );
  }

  if (username.length > 30) return reply("Username maksimal 30 karakter.");
  if (!global.btc) return reply("API key belum dikonfigurasi. Atur global.btc terlebih dahulu.");

  let lobby;
  if (!lobbyInput || /^(acak|random)$/i.test(lobbyInput)) {
    lobby = Math.floor(Math.random() * (MAX_LOBBY - MIN_LOBBY + 1)) + MIN_LOBBY;
  } else {
    lobby = Number(lobbyInput);
    if (!Number.isInteger(lobby) || lobby < MIN_LOBBY || lobby > MAX_LOBBY) {
      return reply("Nomor lobby harus 1 sampai 45, atau gunakan kata `acak`.");
    }
  }

  try {
    await sock.sendMessage(m.chat, { react: { text: "⏳", key: m.key } });

    const response = await axios.get(API_URL, {
      params: {
        apikey: global.btc,
        username,
        lobby
      },
      responseType: "arraybuffer",
      timeout: 60_000,
      maxContentLength: 15 * 1024 * 1024,
      validateStatus: () => true
    });

    const responseBuffer = Buffer.from(response.data);
    if (response.status < 200 || response.status >= 300) {
      throw new Error(getApiError(responseBuffer));
    }

    let image = responseBuffer;
    let imageType = await fileTypeFromBuffer(image);
    if (!imageType?.mime.startsWith("image/")) {
      const imageUrl = getImageUrl(responseBuffer);
      if (!imageUrl) throw new Error(getApiError(responseBuffer));

      const imageResponse = await axios.get(imageUrl, {
        responseType: "arraybuffer",
        timeout: 60_000,
        maxContentLength: 15 * 1024 * 1024
      });
      image = Buffer.from(imageResponse.data);
      imageType = await fileTypeFromBuffer(image);
    }

    if (!imageType?.mime.startsWith("image/")) {
      throw new Error("API tidak mengembalikan gambar yang valid.");
    }

    await sock.sendMessage(m.chat, {
      image,
      caption: `✅ *Fake FF berhasil dibuat*\n› Username: *${username}*\n› Lobby: *${lobby}*`
    }, { quoted: m });
    await sock.sendMessage(m.chat, { react: { text: "✅", key: m.key } });
  } catch (error) {
    console.error("[FAKEFF] Gagal membuat gambar:", error.response?.status || error.message || error);
    await sock.sendMessage(m.chat, { react: { text: "❌", key: m.key } });
    await reply(`Gagal membuat Fake FF: ${error.message || "Terjadi kesalahan saat menghubungi API."}`);
  }
};

handler.help = ["fakeff <username> [1-45|acak]"];
handler.tags = ["maker"];
handler.command = ["fakeff", "fff", "fakeloby"];

export default handler;
