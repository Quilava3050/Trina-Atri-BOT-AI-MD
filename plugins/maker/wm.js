import {
  downloadContentFromMessage,
  prepareWAMessageMedia
} from "@whiskeysockets/baileys";
import {
  sendAudioSticker,
  updateStickerExif
} from "../../control/audio-sticker.js";

const MAX_STICKER_BYTES = 16 * 1024 * 1024;

const unwrapMessage = message => {
  let content = message;
  for (let depth = 0; content && depth < 8; depth += 1) {
    const next =
      content.ephemeralMessage?.message ||
      content.viewOnceMessage?.message ||
      content.viewOnceMessageV2?.message ||
      content.viewOnceMessageV2Extension?.message ||
      content.documentWithCaptionMessage?.message ||
      content.editedMessage?.message;
    if (!next) break;
    content = next;
  }
  return content || {};
};

const findNestedValue = (root, key) => {
  const pending = [{ value: root, depth: 0 }];
  const visited = new WeakSet();
  let scanned = 0;

  while (pending.length && scanned < 2000) {
    const { value, depth } = pending.pop();
    if (!value || typeof value !== "object" || Buffer.isBuffer(value) ||
        ArrayBuffer.isView(value) || depth > 8 || visited.has(value)) {
      continue;
    }
    visited.add(value);
    scanned += 1;

    if (value[key] && typeof value[key] === "object") return value[key];
    for (const nested of Object.values(value)) {
      if (nested && typeof nested === "object" && !Buffer.isBuffer(nested)) {
        pending.push({ value: nested, depth: depth + 1 });
      }
    }
  }
  return null;
};

const getStickerInfo = (quoted, storedMessage) => {
  const root = unwrapMessage(quoted.fakeObj?.message || quoted.message || quoted);
  const quotedContent = unwrapMessage(quoted.message || quoted);
  const storedRoot = unwrapMessage(storedMessage?.message || storedMessage);
  const stickerMessage =
    findNestedValue(storedRoot, "stickerMessage") ||
    findNestedValue(root, "stickerMessage") ||
    findNestedValue(quoted.msg, "stickerMessage") ||
    findNestedValue(quotedContent, "stickerMessage") ||
    quoted.stickerMessage ||
    (quoted.mtype === "stickerMessage" ? quoted.msg : null) ||
    null;
  const audioStickerMessage =
    findNestedValue(storedRoot, "audioStickerMessage") ||
    findNestedValue(root, "audioStickerMessage") ||
    findNestedValue(quoted.msg, "audioStickerMessage") ||
    findNestedValue(quotedContent, "audioStickerMessage") ||
    (quoted.mtype === "audioStickerMessage" ? quoted.msg : null);
  const audioMessage =
    stickerMessage?.audioMessage ||
    findNestedValue(audioStickerMessage, "audioMessage") ||
    findNestedValue(root, "audioMessage") ||
    findNestedValue(quoted.msg, "audioMessage") ||
    findNestedValue(storedRoot, "audioMessage") ||
    quoted.msg?.audioMessage ||
    quoted.audioMessage;
  const mimetype = String(
    quoted.mimetype || quoted.mediaType || stickerMessage?.mimetype || ""
  ).toLowerCase();
  const isAudioSticker = Boolean(
    audioStickerMessage ||
    audioMessage ||
    quoted.mtype === "audioStickerMessage"
  );
  const isSticker = Boolean(stickerMessage) ||
    /webp/i.test(mimetype) ||
    /sticker/i.test(quoted.mtype || "");

  return { stickerMessage, audioMessage, isAudioSticker, isSticker };
};

const reuploadAudioMessage = async (sock, audioMessage) => {
  const stream = await downloadContentFromMessage(audioMessage, "audio");
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_STICKER_BYTES) {
      throw new Error("Audio pada stiker melebihi batas 16 MiB.");
    }
    chunks.push(chunk);
  }
  if (!totalBytes) throw new Error("Audio pada Audio Sticker kosong atau tidak dapat diunduh.");

  const mimetype = audioMessage.mimetype || "audio/ogg; codecs=opus";
  const prepared = await prepareWAMessageMedia(
    { audio: Buffer.concat(chunks, totalBytes), mimetype, ptt: Boolean(audioMessage.ptt) },
    { upload: sock.waUploadToServer }
  );
  if (!prepared?.audioMessage) throw new Error("Audio gagal diunggah ulang.");

  const uploadedAudio = prepared.audioMessage;
  uploadedAudio.ptt = Boolean(audioMessage.ptt);
  uploadedAudio.mimetype = mimetype;
  if (audioMessage.seconds != null) uploadedAudio.seconds = audioMessage.seconds;
  if (audioMessage.waveform) uploadedAudio.waveform = audioMessage.waveform;
  return uploadedAudio;
};

const downloadSticker = async (quoted, stickerMessage) => {
  if (stickerMessage?.url || stickerMessage?.directPath || stickerMessage?.mediaKey) {
    const stream = await downloadContentFromMessage(stickerMessage, "sticker");
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of stream) {
      totalBytes += chunk.length;
      if (totalBytes > MAX_STICKER_BYTES) {
        throw new Error("Ukuran stiker melebihi batas 16 MiB.");
      }
      chunks.push(chunk);
    }
    if (totalBytes) return Buffer.concat(chunks, totalBytes);
  }

  if (typeof quoted.download === "function") {
    const buffer = await quoted.download();
    if (buffer?.length > MAX_STICKER_BYTES) {
      throw new Error("Ukuran stiker melebihi batas 16 MiB.");
    }
    if (buffer?.length) return buffer;
  }
  return null;
};

const isAnimatedWebp = buffer =>
  Buffer.isBuffer(buffer) &&
  (buffer.includes(Buffer.from("ANIM")) ||
    (buffer.length > 20 &&
      buffer.toString("ascii", 12, 16) === "VP8X" &&
      (buffer[20] & 0x02) !== 0));

const handler = async (m, { sock, text, usedPrefix, command, reply }) => {
  if (!m.quoted) {
    return reply(
      `Balas stiker yang ingin diubah watermark-nya.\n` +
      `Contoh: ${usedPrefix + command} MyPack|MyAuthor`
    );
  }

  const quotedKey = m.quoted.key;
  let storedMessage = null;
  if (quotedKey?.id && sock.store?.loadMessage) {
    try {
      storedMessage = await sock.store.loadMessage(
        quotedKey.remoteJid || m.quoted.chat || m.chat,
        quotedKey.id
      );
    } catch (error) {
      console.error("[WM STICKER] Gagal mengambil pesan asli dari store:", error);
    }
  }
  const { stickerMessage, audioMessage, isAudioSticker, isSticker } =
    getStickerInfo(m.quoted, storedMessage);
  if (!isSticker) {
    return reply("Pesan yang dibalas bukan stiker WebP.");
  }

  if (isAudioSticker && !audioMessage) {
    return reply("Audio pada Audio Sticker tidak ditemukan; watermark tidak diubah.");
  }

  await sock.sendMessage(m.chat, { react: { text: "⏳", key: m.key } });
  try {
    const image = await downloadSticker(m.quoted, stickerMessage);
    if (!image) throw new Error("Gagal mengunduh media stiker.");

    const [requestedPack, ...requestedAuthor] = String(text || "").split("|");
    const packname =
      requestedPack.trim() ||
      global.stickpack ||
      "Sticker Pack";
    const author =
      requestedAuthor.join("|").trim() ||
      global.stickauth ||
      "Bot";
    const sticker = await updateStickerExif(
      image,
      packname,
      author,
      isAudioSticker ? ["🔊"] : [""]
    );

    if (isAudioSticker) {
      const uploadedAudioMessage = await reuploadAudioMessage(sock, audioMessage);
      await sendAudioSticker(
        sock,
        m.chat,
        sticker,
        Boolean(stickerMessage?.isAnimated || isAnimatedWebp(sticker)),
        uploadedAudioMessage
      );
    } else {
      await sock.sendMessage(m.chat, { sticker }, { quoted: m });
    }
    await sock.sendMessage(m.chat, { react: { text: "✅", key: m.key } });
  } catch (error) {
    console.error("[WM STICKER] Gagal mengubah watermark:", error);
    await sock.sendMessage(m.chat, { react: { text: "❌", key: m.key } });
    return reply(`❌ Gagal mengubah watermark: ${error.message || error}`);
  }
};

handler.help = ["wm <packname|author>"];
handler.tags = ["maker"];
handler.command = ["wm", "colong", "take"];

export default handler;
