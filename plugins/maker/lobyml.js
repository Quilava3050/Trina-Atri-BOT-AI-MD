import axios from "axios";
import uploadPutIcu from "../../control/uploadPutIcu.js";
import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";

const validRanks = ["gm", "epic", "legend", "mawi", "honor", "glory", "imo"];

const parseJson = data => {
  try {
    const body = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
    return JSON.parse(body);
  } catch {
    return null;
  }
};

const getApiErrorMessage = data => {
  const parsed = parseJson(data);
  return parsed?.message || parsed?.error || "API gagal membuat gambar Fake ML.";
};

const getImageUrl = payload => [
  payload?.result,
  payload?.url,
  payload?.image,
  payload?.data?.result,
  payload?.data?.url,
  payload?.data?.image
].find(value => typeof value === "string" && /^https?:\/\//i.test(value));

const getResultImage = async (data, contentType) => {
  if (contentType.startsWith("image/")) return Buffer.from(data);

  const payload = parseJson(data);
  if (!payload) throw new Error("Respons API bukan gambar atau JSON yang valid.");
  if (payload.status === false) {
    throw new Error(payload.message || payload.error || "API gagal membuat gambar Fake ML.");
  }

  const imageUrl = getImageUrl(payload);
  if (!imageUrl) {
    throw new Error(payload.message || payload.error || "API tidak memberikan URL gambar hasil.");
  }

  const response = await axios.get(imageUrl, {
    responseType: "arraybuffer",
    timeout: 60_000,
    maxContentLength: 10 * 1024 * 1024
  });
  return Buffer.from(response.data);
};

const handler = async (m, { sock, text, usedPrefix, command, reply }) => {
  const target = m.quoted || m;
  const mime = target.mimetype || target.msg?.mimetype || "";

  if (!text?.trim() || !mime) {
    return reply(
      `Kirim atau balas gambar dengan caption:\n` +
      `*${usedPrefix + command} username|rank|border*\n\n` +
      `Rank: ${validRanks.join(", ")}\n` +
      `Border: 0 sampai 16\n` +
      `Contoh: ${usedPrefix + command} Najmy|imo|0`
    );
  }

  if (!/^image\/(?:jpe?g|png)$/i.test(mime)) {
    return reply("Format gambar tidak didukung. Gunakan JPG atau PNG.");
  }

  const parts = text.split("|");
  if (parts.length !== 3) {
    return reply(`Format salah. Contoh: ${usedPrefix + command} MitoExe|gm|1`);
  }

  const username = parts[0].trim();
  const rank = parts[1].trim().toLowerCase();
  const border = Number(parts[2].trim());

  if (!username) return reply("Username tidak boleh kosong.");
  if (username.length > 30) return reply("Username maksimal 30 karakter.");
  if (!validRanks.includes(rank)) {
    return reply(`Rank tidak valid. Pilih: ${validRanks.join(", ")}.`);
  }
  if (!Number.isInteger(border) || border < 0 || border > 16) {
    return reply("Border harus berupa angka 0 sampai 16.");
  }
  if (!global.anabot) {
    return reply("API key belum dikonfigurasi. Atur global.anabot terlebih dahulu.");
  }
  if (typeof target.download !== "function") {
    return reply("Media gambar tidak dapat diunduh.");
  }

  try {
    await sock.sendMessage(m.chat, { react: { text: "⏳", key: m.key } });

    const image = await target.download();
    if (!Buffer.isBuffer(image) || !image.length) {
      throw new Error("Gagal mengunduh gambar dari WhatsApp.");
    }

    const imageType = await fileTypeFromBuffer(image);
    if (!imageType || !["image/jpeg", "image/png"].includes(imageType.mime)) {
      throw new Error("File yang diterima bukan gambar JPG atau PNG yang valid.");
    }

    const squareAvatar = await sharp(image)
      .resize(512, 512, { fit: "cover", position: "attention" })
      .jpeg({ quality: 90 })
      .toBuffer();
    const avatar = await uploadPutIcu(squareAvatar, { mimeType: "image/jpeg" });
    if (!avatar) throw new Error("Gagal mengunggah gambar untuk diproses.");

    const response = await axios.get(
      "https://anabot.my.id/api/maker/ML-fake",
      {
        params: {
          username,
          border,
          rank,
          avatar,
          apikey: global.anabot
        },
        responseType: "arraybuffer",
        timeout: 60_000,
        maxContentLength: 10 * 1024 * 1024,
        headers: { accept: "application/json" },
        validateStatus: () => true
      }
    );

    if (response.status < 200 || response.status >= 300) {
      throw new Error(getApiErrorMessage(response.data));
    }

    const contentType = String(response.headers["content-type"] || "").toLowerCase();
    const result = await getResultImage(response.data, contentType);
    const resultType = await fileTypeFromBuffer(result);
    if (!resultType?.mime.startsWith("image/")) {
      throw new Error("API tidak mengembalikan file gambar yang valid.");
    }

    await sock.sendMessage(m.chat, {
      image: result,
      caption: `✅ *Fake ML berhasil dibuat*\n› Username: *${username}*\n› Rank: *${rank}*\n› Border: *${border}*`
    }, { quoted: m });
    await sock.sendMessage(m.chat, { react: { text: "✅", key: m.key } });
  } catch (error) {
    console.error("[FAKEML] Gagal membuat gambar:", error?.response?.status || error?.message || error);
    await sock.sendMessage(m.chat, { react: { text: "❌", key: m.key } });
    await reply(`Gagal membuat Fake ML: ${error.message || "Terjadi kesalahan."}`);
  }
};

handler.help = ["fakeml <username|rank|border>"];
handler.tags = ["maker"];
handler.command = ["fakeml"];

export default handler;
