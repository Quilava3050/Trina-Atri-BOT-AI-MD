import { fileTypeFromBuffer } from "file-type"
import { generateWAMessageFromContent } from "@whiskeysockets/baileys"
import {
  getGalleryUserAliases,
  isGalleryUploader,
  publishGalleryMedia
} from "../../control/memories-force.js"

const MAX_MEDIA_BYTES = 45 * 1024 * 1024
const VALID_CATEGORIES = new Set(["cewe", "cowo", "together", "video", "bonus", "bromo", "random", "sigma"])
const IMAGE_EXTENSIONS = new Set(["jpg", "png", "webp"])
const VIDEO_EXTENSIONS = new Set(["mp4", "webm"])
const PENDING_UPLOAD_TTL = 15 * 60 * 1000
const MAX_PENDING_UPLOADS = 40
const pendingUploads = new Map()
const CATEGORY_LABELS = {
  cewe: "Poto Cewe",
  cowo: "Poto Cowo",
  together: "Together",
  video: "Video",
  bonus: "Bonus",
  bromo: "Bromo",
  random: "Random",
  sigma: "Sigma Human"
}

const getSessionKey = m => `${m.chat || m.key?.remoteJid || ""}:${m.sender || m.key?.participant || ""}`.toLowerCase()

const prunePendingUploads = () => {
  const now = Date.now()
  for (const [key, state] of pendingUploads) {
    if (state.expiresAt <= now) pendingUploads.delete(key)
  }
}

const getMediaType = media => {
  const mime = media?.mimetype || media?.msg?.mimetype || ""
  if (/^image\//i.test(mime)) return "image"
  if (/^video\//i.test(mime)) return "video"
  return null
}

const canUpload = async (m, sock, isOwner) => {
  if (isOwner) return true
  const senderAliases = await getGalleryUserAliases(sock, [
    ...(m.pamSenderIds || []),
    m.sender,
    m.senderLid,
    m.senderPn,
    m.key?.participant,
    m.key?.participantAlt,
    m.key?.senderPn
  ])
  return isGalleryUploader(senderAliases)
}

const sendCategoryMenu = async (m, { sock, usedPrefix, command }, mediaType) => {
  const categories = [...VALID_CATEGORIES].filter(category =>
    mediaType === "video" ? category === "video" : category !== "video"
  )
  const rows = categories.map(category => ({
    title: CATEGORY_LABELS[category],
    description: category === "bromo" ? "Foto kenangan di Bromo" : `Simpan ke kategori ${CATEGORY_LABELS[category]}`,
    id: `${usedPrefix}${command} pilih ${category}`
  }))
  const menu = generateWAMessageFromContent(m.chat, {
    interactiveMessage: {
      body: { text: "Pilih kategori untuk menyimpan kenangan ini." },
      footer: { text: "Memories Forces · Galeri kelas" },
      nativeFlowMessage: {
        buttons: [{
          name: "single_select",
          buttonParamsJson: JSON.stringify({
            title: "Pilih kategori",
            sections: [{ title: "Kategori galeri", rows }]
          })
        }],
        messageParamsJson: "{}",
        messageVersion: 1
      }
    }
  }, { quoted: m })
  await sock.relayMessage(m.chat, menu.message, { messageId: menu.key.id })
}

const uploadPendingMedia = async (m, { sock, reply }, state) => {
  try {
    await reply("⏳ Memeriksa dan mengunggah media ke galeri...")
    const buffer = await state.media.download()
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error("Media kosong atau gagal diunduh.")
    if (buffer.length > MAX_MEDIA_BYTES) throw new Error("Ukuran media melebihi batas 45 MiB.")

    const detectedType = await fileTypeFromBuffer(buffer)
    if (!detectedType) throw new Error("Format file tidak dapat dikenali.")
    const isImage = IMAGE_EXTENSIONS.has(detectedType.ext)
    const isVideo = VIDEO_EXTENSIONS.has(detectedType.ext)
    if ((!isImage && !isVideo) || (state.category === "video" && !isVideo) ||
      (state.category !== "video" && !isImage)) {
      throw new Error("Jenis file tidak cocok dengan kategori yang dipilih.")
    }

    const result = await publishGalleryMedia({
      buffer,
      extension: detectedType.ext,
      category: state.category,
      type: isVideo ? "video" : "image",
      caption: ""
    })
    await reply(
      `✅ Media berhasil dipublikasikan ke kategori *${CATEGORY_LABELS[state.category]}*.\n` +
      `File: ${result.path}\n` +
      `Commit: ${result.commitUrl}\n` +
      `Vercel akan memperbarui situs setelah deployment selesai.`
    )
    pendingUploads.delete(getSessionKey(m))
  } catch (error) {
    pendingUploads.delete(getSessionKey(m))
    console.error("[UPTOFORCES] Gagal mengunggah media:", error)
    await reply(`❌ Upload gagal: ${error.message || error}`)
  }
}

const handler = async (m, context) => {
  const { sock, text, reply, isOwner, usedPrefix, command } = context
  prunePendingUploads()

  const parts = String(text || "").trim().split(/\s+/).filter(Boolean)
  const firstPart = (parts[0] || "").toLowerCase()
  const key = getSessionKey(m)
  const pending = pendingUploads.get(key)

  if (firstPart === "batal" || firstPart === "cancel") {
    pendingUploads.delete(key)
    return reply("Proses upload dibatalkan.")
  }

  let allowed
  try {
    allowed = await canUpload(m, sock, isOwner)
  } catch (error) {
    console.error("[UPTOFORCES] Gagal memeriksa izin upload:", error)
    return reply(`Gagal memeriksa izin upload: ${error.message || error}`)
  }
  if (!allowed) {
    pendingUploads.delete(key)
    return reply("Kamu belum terdaftar di whitelist. Minta owner menambahkanmu dengan .whiteclass <nomor>.")
  }

  if (firstPart === "pilih") {
    const category = (parts[1] || "").toLowerCase()
    if (!pending || pending.phase !== "category") {
      return reply("Pilihan kategori sudah kedaluwarsa. Kirim/reply media lalu ketik .uptoforces lagi.")
    }
    if (!VALID_CATEGORIES.has(category) ||
      (pending.mediaType === "video" ? category !== "video" : category === "video")) {
      return reply("Kategori tidak cocok dengan media yang dipilih.")
    }
    pending.category = category
    pending.phase = "uploading"
    return uploadPendingMedia(m, context, pending)
  }

  if (VALID_CATEGORIES.has(firstPart)) {
    if (parts.length > 1) {
      return reply("Nama/caption tidak diperlukan. Gunakan .uptoforces <kategori> saja.")
    }
    const media = m.quoted || m
    const mediaType = getMediaType(media)
    const activeMedia = mediaType ? media : pending?.media
    const activeMediaType = mediaType || pending?.mediaType
    if (!activeMedia || !activeMediaType) {
      return reply("Reply/kirim foto atau video lalu ketik .uptoforces untuk memilih kategori.")
    }
    if (activeMediaType === "video" ? firstPart !== "video" : firstPart === "video") {
      return reply(activeMediaType === "video"
        ? "Video hanya bisa dimasukkan ke kategori Video."
        : "Foto tidak bisa dimasukkan ke kategori Video.")
    }

    const state = {
      media: activeMedia,
      mediaType: activeMediaType,
      category: firstPart,
      phase: "uploading",
      expiresAt: Date.now() + PENDING_UPLOAD_TTL
    }
    pendingUploads.set(key, state)
    return uploadPendingMedia(m, context, state)
  }

  if (firstPart) {
    return reply(`Pilihan kategori tidak dikenal. Gunakan: ${[...VALID_CATEGORIES].join(", ")}`)
  }

  const media = m.quoted || m
  const mediaType = getMediaType(media)
  if (!mediaType) {
    return reply("Reply/kirim foto atau video lalu ketik .uptoforces untuk memilih kategori.")
  }

  if (!pending && pendingUploads.size >= MAX_PENDING_UPLOADS) {
    return reply("Antrean upload sedang penuh. Coba lagi beberapa saat.")
  }
  pendingUploads.set(key, {
    media,
    mediaType,
    phase: "category",
    expiresAt: Date.now() + PENDING_UPLOAD_TTL
  })
  try {
    await sendCategoryMenu(m, context, mediaType)
  } catch (error) {
    pendingUploads.delete(key)
    console.error("[UPTOFORCES] Gagal menampilkan pilihan kategori:", error)
    await reply(`Gagal menampilkan pilihan kategori: ${error.message || error}`)
  }
}

handler.help = ["uptoforces"]
handler.tags = ["tools"]
handler.command = ["uptoforces"]

export default handler
