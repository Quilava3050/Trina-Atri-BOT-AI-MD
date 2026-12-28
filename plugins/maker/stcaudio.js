import {
  downloadContentFromMessage,
  downloadMediaMessage,
  prepareWAMessageMedia
} from "@whiskeysockets/baileys";
import axios from "axios";
import { lookup } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import { sendAudioSticker, updateStickerExif } from "../../control/audio-sticker.js";
import { downloadYoutubeAudio, resolveYoutubeVideo } from "../../control/youtube-audio.js";

const execFileAsync = promisify(execFile);
const MAX_DURATION = 60;
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
const MAX_SOURCE_STICKER_BYTES = 2 * 1024 * 1024;
const MAX_STICKER_BYTES = 500 * 1024;
const MAX_ENCODED_STICKER_BYTES = MAX_STICKER_BYTES - 1024;
const EDIT_SESSION_TTL = 10 * 60 * 1000;
const MAX_EDIT_SESSIONS = 25;
const editSessions = new Map();

const createMediaTooLargeError = () =>
  Object.assign(new Error("Ukuran media melebihi batas 64 MiB."), {
    code: "MEDIA_TOO_LARGE"
  });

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

const getVideoInfo = node => {
  if (!node) return null;
  const message = unwrapMessage(node.fakeObj?.message || node.message || {});
  const messageType =
    node.mtype ||
    Object.keys(message).find(key => /videoMessage|documentMessage/i.test(key)) ||
    "";
  const video =
    node.msg?.videoMessage ||
    message.videoMessage ||
    message.documentMessage ||
    node.videoMessage ||
    (node.msg?.url || node.msg?.directPath || node.msg?.mediaKey ? node.msg : null) ||
    (node.url || node.directPath || node.mediaKey ? node : null);
  const mimetype = String(node.mimetype || video?.mimetype || "").toLowerCase();

  if (!video || (!/video/i.test(mimetype) && !/videoMessage/i.test(messageType))) {
    return null;
  }
  return {
    message: video,
    downloadType: /documentMessage/i.test(messageType) ? "document" : "video",
    seconds: Number(video.seconds || node.seconds || 0),
    mimetype: mimetype || "video/mp4"
  };
};

const findNestedValue = (root, key) => {
  const pending = [{ value: root, depth: 0 }];
  const visited = new WeakSet();
  while (pending.length) {
    const { value, depth } = pending.pop();
    if (!value || typeof value !== "object" || Buffer.isBuffer(value) ||
        ArrayBuffer.isView(value) || depth > 8 || visited.has(value)) continue;
    visited.add(value);
    if (value[key] && typeof value[key] === "object") return value[key];
    for (const nested of Object.values(value)) {
      if (nested && typeof nested === "object" && !Buffer.isBuffer(nested)) {
        pending.push({ value: nested, depth: depth + 1 });
      }
    }
  }
  return null;
};

const isAnimatedWebp = buffer =>
  Buffer.isBuffer(buffer) &&
  (buffer.includes(Buffer.from("ANIM")) ||
    (buffer.length > 20 &&
      buffer.toString("ascii", 12, 16) === "VP8X" &&
      (buffer[20] & 0x02) !== 0));

const getStickerInfo = node => {
  if (!node) return null;
  const root = unwrapMessage(node.fakeObj?.message || node.message || {});
  const stickerMessage =
    findNestedValue(root, "stickerMessage") ||
    node.msg?.stickerMessage ||
    (node.mtype === "stickerMessage" || node.mtype === "audioStickerMessage" ? node.msg : null) ||
    node.stickerMessage ||
    null;
  const mimetype = String(node.mimetype || stickerMessage?.mimetype || "").toLowerCase();
  const isSticker = Boolean(stickerMessage) || /webp/i.test(mimetype) || /sticker/i.test(node.mtype || "");
  if (!isSticker || !stickerMessage) return null;
  return {
    message: stickerMessage,
    animated: Boolean(stickerMessage.isAnimated)
  };
};

const downloadSticker = async (node, stickerInfo) => {
  const media = stickerInfo.message;
  if (media.mediaKey || media.directPath || media.url) {
    const stream = await downloadContentFromMessage(media, "sticker");
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of stream) {
      totalBytes += chunk.length;
      if (totalBytes > MAX_SOURCE_STICKER_BYTES) {
        throw new Error("Ukuran stiker melebihi batas 2 MiB.");
      }
      chunks.push(chunk);
    }
    if (totalBytes) {
      const buffer = Buffer.concat(chunks, totalBytes);
      return { buffer, animated: stickerInfo.animated || isAnimatedWebp(buffer) };
    }
  }

  if (typeof node.download === "function") {
    const buffer = await node.download();
    if (buffer?.length > MAX_SOURCE_STICKER_BYTES) {
      throw new Error("Ukuran stiker melebihi batas 2 MiB.");
    }
    if (buffer?.length) return { buffer, animated: stickerInfo.animated || isAnimatedWebp(buffer) };
  }
  throw new Error("Gagal mengunduh media stiker. Coba kirim ulang stikernya.");
};

const downloadVideo = async (node, videoInfo, client) => {
  const media = videoInfo.message;
  if (media.mediaKey || media.directPath || media.url) {
    try {
      const stream = await downloadContentFromMessage(media, videoInfo.downloadType);
      const chunks = [];
      let totalBytes = 0;
      for await (const chunk of stream) {
        totalBytes += chunk.length;
        if (totalBytes > MAX_MEDIA_BYTES) throw createMediaTooLargeError();
        chunks.push(chunk);
      }
      if (totalBytes) return Buffer.concat(chunks, totalBytes);
    } catch (error) {
      if (error?.code === "MEDIA_TOO_LARGE") throw error;
    }
  }

  const message = node.fakeObj?.message ? node.fakeObj : node;
  if (message.message && typeof downloadMediaMessage === "function") {
    try {
      const buffer = await downloadMediaMessage(message, "buffer", {}, {
        logger: { info() {}, error() {}, warn() {}, debug() {} },
        reuploadRequest: client?.updateMediaMessage
      });
      if (buffer?.length > MAX_MEDIA_BYTES) throw createMediaTooLargeError();
      if (buffer?.length) return buffer;
    } catch (error) {
      if (error?.code === "MEDIA_TOO_LARGE") throw error;
    }
  }

  if (typeof node.download === "function") {
    try {
      const buffer = await node.download();
      if (buffer?.length > MAX_MEDIA_BYTES) throw createMediaTooLargeError();
      if (buffer?.length) return buffer;
    } catch (error) {
      if (error?.code === "MEDIA_TOO_LARGE") throw error;
    }
  }

  throw new Error("Gagal mengunduh video. Coba kirim ulang videonya.");
};

const findAudioMessage = message => {
  const content = unwrapMessage(message || {});
  return content.audioMessage || null;
};

const downloadAudioMessage = async message => {
  const audio = findAudioMessage(message?.message) ||
    (message?.mtype === "audioMessage" ? message.msg : null) ||
    message?.msg?.audioMessage;
  if (!audio) throw new Error("Balas sesi dengan voice note atau pesan audio.");

  const stream = await downloadContentFromMessage(audio, "audio");
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_MEDIA_BYTES) throw createMediaTooLargeError();
    chunks.push(chunk);
  }
  if (!totalBytes) throw new Error("Voice note kosong atau gagal diunduh.");
  return { buffer: Buffer.concat(chunks, totalBytes), seconds: Number(audio.seconds) || 0 };
};

const parseAudioUrl = text => {
  const match = String(text || "").match(/https?:\/\/[^\s]+/i);
  if (!match) return null;
  try {
    const url = new URL(match[0].replace(/[),.]+$/, ""));
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
};

const isPublicAddress = address => {
  const version = isIP(address);
  if (version === 4) {
    const parts = address.split(".").map(Number);
    const [a, b, c] = parts;
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 192 && b === 0 && c === 2) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (version !== 6) return false;
  const normalized = address.toLowerCase();
  return !(
    normalized === "::" ||
    normalized === "::1" ||
    normalized.startsWith("::ffff:") ||
    /^f[cd]/.test(normalized) ||
    /^fe[89ab]/.test(normalized) ||
    normalized.startsWith("ff") ||
    normalized.startsWith("2001:db8:")
  );
};

const lookupPublicAddress = async hostname => {
  if (hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error("URL audio harus mengarah ke host publik.");
  }
  const addresses = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(entry => !isPublicAddress(entry.address))) {
    throw new Error("Host URL audio tidak valid atau bukan alamat publik.");
  }
  return addresses[0];
};

const downloadPublicAudio = async inputUrl => {
  let url = new URL(inputUrl);
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    if (url.protocol !== "https:" || url.port && url.port !== "443" || url.username || url.password) {
      throw new Error("URL audio hanya boleh menggunakan HTTPS pada port standar.");
    }

    const address = await lookupPublicAddress(url.hostname);
    const agent = new https.Agent({
      lookup: (_hostname, options, callback) => {
        if (options?.all) {
          callback(null, [address]);
        } else {
          callback(null, address.address, address.family);
        }
      }
    });

    let response;
    try {
      response = await axios.get(url.toString(), {
        responseType: "stream",
        timeout: 60000,
        maxRedirects: 0,
        httpsAgent: agent,
        validateStatus: () => true,
        headers: { "User-Agent": "Mozilla/5.0" }
      });

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.location;
        response.data.destroy();
        if (!location) throw new Error("Redirect URL audio tidak memiliki tujuan.");
        if (redirects === 5) throw new Error("Terlalu banyak redirect saat mengambil URL audio.");
        url = new URL(location, url);
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        response.data.destroy();
        throw new Error(`Gagal mengunduh URL audio (HTTP ${response.status}).`);
      }

      const contentType = String(response.headers["content-type"] || "").toLowerCase();
      const hasAudioExtension = /\.(mp3|m4a|aac|ogg|opus|wav|flac|mp4|webm)(?:$|[?#])/i.test(url.pathname + url.search);
      if (!contentType.startsWith("audio/") &&
          !contentType.includes("application/octet-stream") &&
          !hasAudioExtension) {
        response.data.destroy();
        throw new Error("URL harus mengarah langsung ke file audio (MP3, M4A, OGG, WAV, atau sejenisnya).");
      }

      const length = Number(response.headers["content-length"] || 0);
      if (length > MAX_MEDIA_BYTES) {
        response.data.destroy();
        throw createMediaTooLargeError();
      }
      const chunks = [];
      let totalBytes = 0;
      for await (const chunk of response.data) {
        totalBytes += chunk.length;
        if (totalBytes > MAX_MEDIA_BYTES) {
          response.data.destroy();
          throw createMediaTooLargeError();
        }
        chunks.push(chunk);
      }
      if (!totalBytes) throw new Error("File audio dari URL kosong.");
      return Buffer.concat(chunks, totalBytes);
    } finally {
      agent.destroy();
    }
  }
  throw new Error("Gagal mengikuti URL audio.");
};

const downloadLinkedAudio = async inputUrl => {
  const url = new URL(inputUrl);
  const host = url.hostname.toLowerCase();
  const isYoutube = host === "youtu.be" || host === "youtube.com" ||
    host.endsWith(".youtube.com") || host === "youtube-nocookie.com";
  const isTiktok = host === "tiktok.com" || host.endsWith(".tiktok.com");

  if (isYoutube) {
    const video = await resolveYoutubeVideo(url.toString());
    const result = await downloadYoutubeAudio(video);
    if (result.buffer.length > MAX_MEDIA_BYTES) throw createMediaTooLargeError();
    return result.buffer;
  }

  if (isTiktok) {
    if (!global.btc) throw new Error("API downloader TikTok belum dikonfigurasi.");
    const endpoint = `https://api.botcahx.eu.org/api/download/tiktok?apikey=${encodeURIComponent(global.btc)}&url=${encodeURIComponent(url.toString())}`;
    const { data } = await axios.get(endpoint, {
      timeout: 30000,
      maxContentLength: 2 * 1024 * 1024
    });
    const audio = data?.result?.audio;
    const audioUrl = Array.isArray(audio) ? audio[0] : audio;
    if (!data?.status || !audioUrl) {
      throw new Error(data?.message || "Audio dari TikTok tidak tersedia.");
    }
    return downloadPublicAudio(audioUrl);
  }

  return downloadPublicAudio(url.toString());
};

const createTempPaths = () => {
  const id = randomBytes(12).toString("hex");
  return {
    input: path.join(os.tmpdir(), `stcaudio-${id}.media`),
    sticker: path.join(os.tmpdir(), `stcaudio-${id}.webp`),
    audio: path.join(os.tmpdir(), `stcaudio-${id}.ogg`)
  };
};

const buildVideoFilter = (crop, profile) => {
  const scale = crop
    ? `scale=${profile.size}:${profile.size}:force_original_aspect_ratio=increase:flags=lanczos,crop=${profile.size}:${profile.size}`
    : `scale=${profile.size}:${profile.size}:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=${profile.size}:${profile.size}:(ow-iw)/2:(oh-ih)/2:color=#00000000`;
  return `fps=${profile.fps},${scale},setsar=1`;
};

const encodeAnimatedSticker = async (inputPath, outputPath, crop) => {
  const profiles = [
    { fps: 12, size: 512, quality: 42, compression: 4 },
    { fps: 12, size: 416, quality: 34, compression: 3 },
    { fps: 10, size: 320, quality: 26, compression: 2 },
    { fps: 10, size: 256, quality: 20, compression: 2 },
    { fps: 8, size: 192, quality: 16, compression: 1 },
    { fps: 8, size: 160, quality: 12, compression: 1 },
    { fps: 6, size: 128, quality: 10, compression: 1 }
  ];

  for (const profile of profiles) {
    await execFileAsync(ffmpegInstaller.path, [
      "-y",
      "-hide_banner",
      "-loglevel", "error",
      "-i", inputPath,
      "-t", String(MAX_DURATION),
      "-an",
      "-vf", buildVideoFilter(crop, profile),
      "-c:v", "libwebp",
      "-lossless", "0",
      "-compression_level", String(profile.compression),
      "-q:v", String(profile.quality),
      "-loop", "0",
      "-preset", "picture",
      "-vsync", "0",
      "-threads", "1",
      outputPath
    ], { maxBuffer: 8 * 1024 * 1024 });

    const sticker = await fs.readFile(outputPath);
    if (sticker.length <= MAX_ENCODED_STICKER_BYTES) return sticker;
    await fs.unlink(outputPath);
  }

  throw new Error("Ukuran animasi stiker masih melebihi batas 500 KiB setelah kompresi.");
};

const parseDuration = stderr => {
  const matches = [...String(stderr || "").matchAll(/out_time_us=(\d+)/g)];
  if (!matches.length) return 0;
  const seconds = Number(matches[matches.length - 1][1]) / 1_000_000;
  return Number.isFinite(seconds) ? seconds : 0;
};

const makeWaveform = (buffer, length = 64) => {
  const waveform = Buffer.alloc(length);
  for (let index = 0; index < length; index += 1) {
    const sample = buffer[(index * 19 + 7) % buffer.length];
    waveform[index] = 18 + (sample % 76);
  }
  return waveform;
};

const encodeAudioToOpus = async (inputPath, outputPath, fallbackSeconds = 0) => {
  let result;
  try {
    result = await execFileAsync(ffmpegInstaller.path, [
      "-y",
      "-hide_banner",
      "-loglevel", "error",
      "-i", inputPath,
      "-map", "0:a:0",
      "-vn",
      "-t", String(MAX_DURATION),
      "-af", "aresample=48000:async=1:first_pts=0",
      "-c:a", "libopus",
      "-b:a", "48k",
      "-vbr", "on",
      "-compression_level", "10",
      "-ac", "1",
      "-ar", "48000",
      "-application", "voip",
      "-f", "ogg",
      "-progress", "pipe:2",
      "-nostats",
      outputPath
    ], { maxBuffer: 8 * 1024 * 1024 });
  } catch (error) {
    throw new Error(
      `Gagal memproses audio sumber. Pastikan file memiliki audio yang valid. ${error.message || ""}`.trim()
    );
  }

  const buffer = await fs.readFile(outputPath);
  if (buffer.length < 200) throw new Error("Audio hasil konversi kosong atau tidak valid.");
  return {
    buffer,
    seconds: Math.max(
      1,
      Math.min(
        MAX_DURATION,
        Math.round(parseDuration(result.stderr) || fallbackSeconds || MAX_DURATION)
      )
    )
  };
};

const buildAudioMessage = async (client, buffer, seconds) => {
  const prepared = await prepareWAMessageMedia(
    { audio: buffer, mimetype: "audio/ogg; codecs=opus", ptt: false },
    { upload: client.waUploadToServer }
  );
  const audioMessage = prepared?.audioMessage;
  if (!audioMessage) throw new Error("Audio Opus gagal disiapkan untuk Audio Sticker.");

  audioMessage.seconds = seconds;
  audioMessage.ptt = false;
  audioMessage.mimetype = "audio/ogg; codecs=opus";
  audioMessage.waveform = makeWaveform(buffer);
  return audioMessage;
};

const createAudioStickerMessage = async (client, sourceBuffer, fallbackSeconds, paths, packname, author, stickerWebp, animated = true) => {
  await fs.writeFile(paths.input, sourceBuffer);
  const audio = await encodeAudioToOpus(paths.input, paths.audio, fallbackSeconds);
  const audioMessage = await buildAudioMessage(client, audio.buffer, audio.seconds);
  const sticker = await updateStickerExif(stickerWebp, packname, author, ["🔊"]);
  return { sticker, audioMessage, animated: animated || isAnimatedWebp(sticker) };
};

const pruneEditSessions = () => {
  const now = Date.now();
  for (const [id, session] of editSessions) {
    if (session.expiresAt <= now) editSessions.delete(id);
  }
  while (editSessions.size >= MAX_EDIT_SESSIONS) {
    editSessions.delete(editSessions.keys().next().value);
  }
};

const createEditSession = async (sock, m, stickerWebp, packname, author, animated) => {
  pruneEditSessions();
  const sessionMessage = await sock.sendMessage(
    m.chat,
    {
      text:
        "🔊 *Audio Sticker siap!*\n\n" +
        "Untuk mengganti suaranya, balas pesan ini dengan *voice note*, file audio, atau link YouTube/TikTok/audio langsung.\n" +
        `Audio dipotong maksimal ${MAX_DURATION} detik. Sesi berlaku 10 menit.`
    },
    { quoted: m }
  );
  const messageId = sessionMessage?.key?.id;
  if (!messageId) throw new Error("Pesan sesi edit tidak memiliki ID.");

  editSessions.set(messageId, {
    chat: m.chat,
    sender: m.sender || m.key?.participant || m.key?.remoteJid,
    stickerWebp,
    animated,
    packname,
    author,
    expiresAt: Date.now() + EDIT_SESSION_TTL,
    busy: false
  });
};

const handleEditSessionMessage = async (m, { sock, reply }) => {
  const quotedId = m.quoted?.key?.id || m.msg?.contextInfo?.stanzaId;
  if (!quotedId) return false;

  const session = editSessions.get(quotedId);
  if (!session) return false;
  if (session.expiresAt <= Date.now()) {
    editSessions.delete(quotedId);
    await reply("⏰ Sesi edit Audio Sticker sudah berakhir. Buat stiker baru dengan .stcaudio.");
    return true;
  }

  const sender = m.sender || m.key?.participant || m.key?.remoteJid;
  if (session.chat !== m.chat || session.sender !== sender) {
    await reply("❌ Sesi edit ini hanya bisa digunakan oleh pembuat stiker di chat tersebut.");
    return true;
  }

  const audioMessage = findAudioMessage(m.message) ||
    (m.mtype === "audioMessage" ? m.msg : null) ||
    m.msg?.audioMessage;
  const audioUrl = parseAudioUrl(m.text || m.body);
  if (!audioMessage && !audioUrl) {
    await reply("Balas sesi dengan voice note, file audio, atau link YouTube/TikTok/audio langsung.");
    return true;
  }
  if (session.busy) {
    await reply("⏳ Audio Sticker ini sedang diproses. Tunggu sebentar ya.");
    return true;
  }

  session.busy = true;
  const paths = createTempPaths();
  try {
    await sock.sendMessage(m.chat, { react: { text: "⏳", key: m.key } });
    const source = audioMessage
      ? await downloadAudioMessage(m)
      : { buffer: await downloadLinkedAudio(audioUrl.toString()), seconds: 0 };
    const { sticker, audioMessage: encodedAudio, animated } = await createAudioStickerMessage(
      sock,
      source.buffer,
      source.seconds || 0,
      paths,
      session.packname,
      session.author,
      session.stickerWebp,
      session.animated
    );

    await sendAudioSticker(sock, m.chat, sticker, animated, encodedAudio);
    await sock.sendMessage(m.chat, { react: { text: "✅", key: m.key } });
    await reply("✅ Suara Audio Sticker berhasil diganti. Kamu bisa membalas sesi ini lagi untuk menggantinya kembali.");
  } catch (error) {
    console.error("[STCAUDIO] Gagal mengganti suara:", error);
    await sock.sendMessage(m.chat, { react: { text: "❌", key: m.key } }).catch(() => {});
    await reply(`❌ Gagal mengganti suara: ${error.message || error}`);
  } finally {
    session.busy = false;
    await Promise.all(Object.values(paths).map(file => fs.unlink(file).catch(() => {})));
  }
  return true;
};

const handler = async (m, { sock, text, usedPrefix, command, reply }) => {
  const rawText = String(text || "").trim();
  const crop = /(?:^|\s)-crop(?=\s|$)/i.test(rawText);
  const stickerOptions = rawText
    .replace(/(?:^|\s)-crop(?=\s|$)/ig, " ")
    .replace(/https?:\/\/[^\s]+/ig, " ")
    .trim();
  const [customPack, ...customAuthor] = stickerOptions.split("|");
  const packname =
    customPack?.trim() ||
    global.stickpack ||
    global.namaBot ||
    "Trina";
  const author =
    customAuthor.join("|").trim() ||
    global.stickauth ||
    global.namaOwner ||
    m.pushName ||
    "Sticker";

  const quotedSticker = getStickerInfo(m.quoted);
  if (quotedSticker) {
    const audioUrl = parseAudioUrl(rawText);
    if (rawText && /https?:\/\//i.test(rawText) && !audioUrl) {
      return reply("❌ Link tidak valid. Gunakan link HTTPS dari YouTube, TikTok, atau file audio langsung.");
    }

    const paths = createTempPaths();
    try {
      await sock.sendMessage(m.chat, { react: { text: "⏳", key: m.key } });
      const stickerSource = await downloadSticker(m.quoted, quotedSticker);
      if (!audioUrl) {
        await createEditSession(
          sock,
          m,
          stickerSource.buffer,
          packname,
          author,
          stickerSource.animated
        );
        await sock.sendMessage(m.chat, { react: { text: "✅", key: m.key } });
        return;
      }

      const audioBuffer = await downloadLinkedAudio(audioUrl.toString());
      const { sticker, audioMessage, animated } = await createAudioStickerMessage(
        sock,
        audioBuffer,
        0,
        paths,
        packname,
        author,
        stickerSource.buffer,
        stickerSource.animated
      );
      await sendAudioSticker(sock, m.chat, sticker, animated, audioMessage);
      await sock.sendMessage(m.chat, { react: { text: "✅", key: m.key } });
      return reply("✅ Suara stiker berhasil diganti. Stiker baru sudah dikirim.");
    } catch (error) {
      console.error("[STCAUDIO] Gagal mengganti suara stiker:", error);
      await sock.sendMessage(m.chat, { react: { text: "❌", key: m.key } }).catch(() => {});
      return reply(`❌ Gagal mengganti suara stiker: ${error.message || error}`);
    } finally {
      await Promise.all(Object.values(paths).map(file => fs.unlink(file).catch(() => {})));
    }
  }

  const ownVideo = getVideoInfo(m);
  const quotedVideo = getVideoInfo(m.quoted);
  const videoInfo = ownVideo || quotedVideo;
  const videoNode = ownVideo ? m : m.quoted;

  if (!videoInfo) {
    return reply(
      `Kirim atau balas video dengan \`${usedPrefix}${command}\`.\n` +
      `Gunakan \`${usedPrefix}${command} -crop\` untuk hasil kotak 1:1.\n` +
      `Balas stiker dengan \`${usedPrefix}${command}\` untuk membuka sesi edit audio.\n` +
      `Balas stiker dengan \`${usedPrefix}${command} <URL audio>\` untuk mengganti audio langsung.\n` +
      `Opsional: \`${usedPrefix}${command} -crop Pack|Author\``
    );
  }
  if (videoInfo.seconds > MAX_DURATION) {
    return reply(`Durasi video maksimal ${MAX_DURATION} detik.`);
  }

  const react = async emoji => {
    try {
      await sock.sendMessage(m.chat, { react: { text: emoji, key: m.key } });
    } catch (error) {
      console.warn("[STCAUDIO] Gagal mengirim reaksi:", error.message || error);
    }
  };

  const paths = createTempPaths();
  await react("⏳");
  try {
    const video = await downloadVideo(videoNode, videoInfo, sock);
    await fs.writeFile(paths.input, video);

    const audio = await encodeAudioToOpus(paths.input, paths.audio, videoInfo.seconds);
    const audioMessage = await buildAudioMessage(sock, audio.buffer, audio.seconds);
    const stickerWebp = await encodeAnimatedSticker(paths.input, paths.sticker, crop);
    const sticker = await updateStickerExif(stickerWebp, packname, author, ["🔊"]);
    if (sticker.length > MAX_STICKER_BYTES) {
      throw new Error("Ukuran WebP Audio Sticker melebihi batas 500 KiB.");
    }

    await sendAudioSticker(sock, m.chat, sticker, true, audioMessage);
    await react("✅");
    try {
      await createEditSession(sock, m, sticker, packname, author, true);
    } catch (sessionError) {
      console.error("[STCAUDIO] Gagal membuat sesi edit:", sessionError);
      return reply("✅ Audio Sticker berhasil dibuat, tetapi sesi penggantian suara gagal disiapkan.");
    }
  } catch (error) {
    console.error("[STCAUDIO] Gagal membuat Audio Sticker:", error);
    await react("❌");
    return reply(`❌ Gagal membuat Audio Sticker: ${error.message || error}`);
  } finally {
    await Promise.all(
      Object.values(paths).map(file => fs.unlink(file).catch(() => {}))
    );
  }
};

handler.help = [
  "stcaudio [-crop] [pack|author]",
  "Balas sesi stcaudio dengan VN/audio/link untuk mengganti suara",
  "Balas stiker dengan stcaudio <URL audio> untuk mengganti suaranya langsung"
];
handler.tags = ["maker"];
handler.command = ["stcaudio", "audiosticker", "stikeraudio", "stickeraudio", "figurinhasom", "saudio"];
handler.desc = "Membuat Audio Sticker dari video, opsional potong kotak 1:1";
handler.onMessage = handleEditSessionMessage;

export default handler;
