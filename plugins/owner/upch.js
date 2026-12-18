import fs from "fs"
import ffmpeg from "fluent-ffmpeg"
import path from "path"
import { fileURLToPath } from "url"
import { randomUUID } from "crypto"
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg"
import {
  downloadContentFromMessage,
  generateWAMessageFromContent,
  prepareWAMessageMedia
} from "@whiskeysockets/baileys"
import { ensureAudioStickerProtoPatched } from "../../control/audio-sticker.js"
import { generateWaveform } from "../../control/lib/audio-waveform.js"
ffmpeg.setFfmpegPath(ffmpegInstaller.path)

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const MAX_STICKER_AUDIO_BYTES = 16 * 1024 * 1024

const findNestedValue = (root, key) => {
  const pending = [root]
  const visited = new WeakSet()

  while (pending.length) {
    const value = pending.pop()
    if (!value || typeof value !== "object" || Buffer.isBuffer(value) || visited.has(value)) continue
    visited.add(value)

    if (value[key] && typeof value[key] === "object") return value[key]
    for (const nested of Object.values(value)) {
      if (nested && typeof nested === "object" && !Buffer.isBuffer(nested)) pending.push(nested)
    }
  }
  return null
}

const downloadMediaBuffer = async (media, type, quoted, allowQuotedFallback = false) => {
  const stream = await downloadContentFromMessage(media, type)
  const chunks = []
  let totalBytes = 0
  for await (const chunk of stream) {
    totalBytes += chunk.length
    if (totalBytes > MAX_STICKER_AUDIO_BYTES) {
      throw new Error("Media Audio Sticker melebihi batas 16 MiB.")
    }
    chunks.push(chunk)
  }
  if (totalBytes) return Buffer.concat(chunks, totalBytes)

  if (allowQuotedFallback && typeof quoted.download === "function") {
    const buffer = await quoted.download()
    if (buffer?.length && buffer.length <= MAX_STICKER_AUDIO_BYTES) return buffer
  }
  throw new Error("Media Audio Sticker kosong atau gagal diunduh.")
}

const isAnimatedWebp = buffer =>
  buffer.includes(Buffer.from("ANIM")) ||
  (buffer.length > 20 &&
    buffer.toString("ascii", 12, 16) === "VP8X" &&
    (buffer[20] & 0x02) !== 0)

const handler = async (m, { sock, reply, text, example }) => {
  let tmpInput
  let tmpOutput

  try {
    if (!global.idChannel) return reply("global.idChannel belum diisi!")

    const q = m.quoted ? m.quoted : m
    const mime = q.mimetype || ""
    const quotedRoot = q.fakeObj?.message || q.message || q.msg || q
    const audioStickerMessage = findNestedValue(quotedRoot, "audioStickerMessage")
    const stickerMessage =
      findNestedValue(audioStickerMessage, "stickerMessage") ||
      findNestedValue(quotedRoot, "stickerMessage") ||
      (q.mtype === "stickerMessage" || q.mtype === "audioStickerMessage" ? q.msg : null)
    const audioMessage =
      findNestedValue(audioStickerMessage, "audioMessage") ||
      stickerMessage?.audioMessage ||
      (q.mtype === "audioMessage" ? q.msg : null)

    // ContextInfo pengganti extAd yang ringan dan rapi khusus Channel
    const contextInfo = {
      forwardingScore: 999,
      isForwarded: true,
      forwardedNewsletterMessageInfo: {
        newsletterJid: global.idChannel,
        serverMessageId: 1,
        newsletterName: global.versiBot || "Official Channel"
      }
    }

    // Audio Sticker contains both WebP sticker media and its embedded audio.
    if (audioStickerMessage || (stickerMessage && audioMessage)) {
      if (!stickerMessage || !audioMessage) {
        throw new Error("Audio Sticker tidak memiliki media stiker atau audio yang lengkap.")
      }
      reply("Wait...")
      const stickerBuffer = await downloadMediaBuffer(stickerMessage, "sticker", q, true)
      const sourceAudioBuffer = await downloadMediaBuffer(audioMessage, "audio", q)
      const audioId = randomUUID()
      tmpInput = path.join(__dirname, `temp_sticker_audio_input_${audioId}.bin`)
      tmpOutput = path.join(__dirname, `temp_sticker_audio_output_${audioId}.ogg`)
      fs.writeFileSync(tmpInput, sourceAudioBuffer)
      await new Promise((resolve, reject) => {
        ffmpeg(tmpInput)
          .noVideo()
          .audioCodec("libopus")
          .audioBitrate("48k")
          .audioFrequency(48000)
          .audioChannels(1)
          .format("ogg")
          .outputOptions(["-application voip", "-map_metadata -1"])
          .on("end", resolve)
          .on("error", reject)
          .save(tmpOutput)
      })
      const audioBuffer = fs.readFileSync(tmpOutput)
      if (!audioBuffer.length) throw new Error("Audio hasil konversi kosong.")
      const waveform = await generateWaveform(audioBuffer)
      const stickerOptions = {
        mimetype: "image/webp",
        isAnimated: Boolean(stickerMessage.isAnimated) || isAnimatedWebp(stickerBuffer)
      }

      if (typeof sock.sendStAudioMessage === "function") {
        await sock.sendStAudioMessage(global.idChannel, {
          sticker: stickerBuffer,
          audio: audioBuffer,
          stickerOptions,
          audioOptions: {
            mimetype: "audio/ogg; codecs=opus",
            ptt: false,
            ...(audioMessage.seconds != null ? { seconds: audioMessage.seconds } : {}),
            waveform
          }
        })
        return reply("Succes send audio sticker to channel!")
      }

      console.warn("[UPCH] Native sendStAudioMessage tidak tersedia; memakai relay fallback.")
      ensureAudioStickerProtoPatched()
      const uploadOptions = {
        upload: sock.waUploadToServer,
        jid: global.idChannel
      }
      const [stickerMedia, audioMedia] = await Promise.all([
        prepareWAMessageMedia(
          {
            sticker: stickerBuffer,
            ...stickerOptions
          },
          uploadOptions
        ),
        prepareWAMessageMedia(
          {
            audio: audioBuffer,
            mimetype: "audio/ogg; codecs=opus",
            ptt: false
          },
          uploadOptions
        )
      ])
      if (!stickerMedia?.stickerMessage || !audioMedia?.audioMessage) {
        throw new Error("Media Audio Sticker gagal disiapkan untuk channel.")
      }

      stickerMedia.stickerMessage.stickerSentTs = Date.now()
      stickerMedia.stickerMessage.audioMessage = audioMedia.audioMessage
      if (audioMessage.seconds != null) {
        stickerMedia.stickerMessage.audioMessage.seconds = audioMessage.seconds
      }
      stickerMedia.stickerMessage.audioMessage.waveform = waveform

      const channelMessage = generateWAMessageFromContent(
        global.idChannel,
        { audioStickerMessage: { message: stickerMedia } },
        { userJid: sock.user.id }
      )
      await sock.relayMessage(global.idChannel, channelMessage.message, {
        messageId: channelMessage.key.id
      })
      return reply("Succes send audio sticker to channel!")
    }

    if (stickerMessage) {
      reply("Wait...")
      const stickerBuffer = await downloadMediaBuffer(stickerMessage, "sticker", q, true)
      await sock.sendMessage(global.idChannel, {
        sticker: stickerBuffer,
        mimetype: "image/webp",
        isAnimated: Boolean(stickerMessage.isAnimated) || isAnimatedWebp(stickerBuffer)
      })
      return reply("Succes send sticker to channel!")
    }

    // 1. Kirim Pesan Teks
    if (!mime) {
      if (!text) return reply(example("pesannya (support audio/foto/video)"))
      await sock.sendMessage(
        global.idChannel,
        {
          text,
          contextInfo
        }
      )
      return reply("Succes send to channel!")
    }

    // 2. Kirim Gambar
    if (/image/.test(mime)) {
      reply("Wait...")
      const img = await q.download()

      await sock.sendMessage(
        global.idChannel,
        {
          image: img,
          caption: text || "",
          contextInfo
        }
      )

      return reply("Succes send to channel!")
    }

    // 3. Kirim Video
    if (/video/.test(mime)) {
      reply("Wait...")
      const vid = await q.download()

      await sock.sendMessage(
        global.idChannel,
        {
          video: vid,
          caption: text || "",
          mimetype: "video/mp4",
          contextInfo
        }
      )

      return reply("Succes send to channel!")
    }

    // 4. Kirim Audio / Voice Note
    if (/audio/.test(mime)) {
      reply("Wait...")
      const media = await q.download()

      const id = randomUUID()
      tmpInput = path.join(__dirname, `temp_input_${id}.mp3`)
      tmpOutput = path.join(__dirname, `temp_output_${id}.ogg`)

      fs.writeFileSync(tmpInput, media)

      await new Promise((resolve, reject) => {
        ffmpeg(tmpInput)
          .toFormat("ogg")
          .audioCodec("libopus")
          .on("end", resolve)
          .on("error", reject)
          .save(tmpOutput)
      })

      const converted = fs.readFileSync(tmpOutput)
      const waveformArray = await generateWaveform(converted)

      await sock.sendMessage(global.idChannel, {
        audio: converted,
        mimetype: "audio/ogg; codecs=opus",
        ptt: true,
        waveform: waveformArray,
        contextInfo
      })

      return reply("Succes send to channel!")
    }

    reply("⚠️ Jenis file tidak didukung.")

  } catch (err) {
    console.error("[UPCH] Gagal mengirim ke channel:", err)
    reply(`Gagal mengirim ke channel: ${err.message || err}`)
  } finally {
    if (tmpInput && fs.existsSync(tmpInput)) fs.unlinkSync(tmpInput)
    if (tmpOutput && fs.existsSync(tmpOutput)) fs.unlinkSync(tmpOutput)
  }
}

handler.command = ["upch"]
handler.owner = true

export default handler