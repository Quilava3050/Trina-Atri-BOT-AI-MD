import { generateWAMessageFromContent } from "@whiskeysockets/baileys"
import { deleteGalleryMedia } from "../../control/memories-force.js"

const MEDIA_PATH_PATTERN =
  /uploads\/(?:cewe|cowo|together|bonus|bromo|random|sigma)\/[a-f0-9-]{36}\.(?:jpg|png|webp)|uploads\/video\/[a-f0-9-]{36}\.(?:mp4|webm)/i
const VALID_MEDIA_PATH_PATTERN =
  /^(?:uploads\/(?:cewe|cowo|together|bonus|bromo|random|sigma)\/[a-f0-9-]{36}\.(?:jpg|png|webp)|uploads\/video\/[a-f0-9-]{36}\.(?:mp4|webm))$/i

const getRequestedPath = (m, text) => {
  const directPath = String(text || "").trim()
  const match = (m.quoted?.text || m.quoted?.caption || "").match(MEDIA_PATH_PATTERN)
  return directPath || match?.[0] || null
}

const sendDeleteConfirmation = async (m, { sock, usedPrefix, command }, mediaPath) => {
  const message = generateWAMessageFromContent(m.chat, {
    interactiveMessage: {
      body: {
        text:
          `Yakin menghapus media ini dari galeri?\n\n${mediaPath}\n\n` +
          `Media dihapus dari website melalui commit baru. Riwayat GitHub sebelumnya tetap menyimpannya.`
      },
      footer: { text: "Aksi ini hanya tersedia untuk owner bot." },
      nativeFlowMessage: {
        buttons: [
          {
            name: "quick_reply",
            buttonParamsJson: JSON.stringify({
              display_text: "Ya, hapus dari galeri",
              id: `${usedPrefix}${command} konfirmasi ${mediaPath}`
            })
          },
          {
            name: "quick_reply",
            buttonParamsJson: JSON.stringify({
              display_text: "Batal",
              id: `${usedPrefix}${command} batal`
            })
          }
        ],
        messageParamsJson: "{}",
        messageVersion: 1
      }
    }
  }, { quoted: m })

  await sock.relayMessage(m.chat, message.message, { messageId: message.key.id })
}

const handler = async (m, context) => {
  const { text, reply, isOwner } = context
  if (!isOwner) return reply("Perintah ini hanya bisa digunakan owner bot.")

  const parts = String(text || "").trim().split(/\s+/).filter(Boolean)
  const action = (parts.shift() || "").toLowerCase()
  if (action === "batal" || action === "cancel") {
    return reply("Penghapusan dibatalkan.")
  }

  if (action === "konfirmasi") {
    const mediaPath = parts.join(" ")
    if (!VALID_MEDIA_PATH_PATTERN.test(mediaPath)) {
      return reply("Path media tidak valid. Reply pesan sukses upload dengan .delforces untuk memulai lagi.")
    }

    try {
      const result = await deleteGalleryMedia(mediaPath)
      return reply(
        `✅ Media berhasil dihapus dari galeri.\n` +
        `File: ${result.path}\n` +
        `Commit: ${result.commitUrl}\n` +
        `Vercel akan memperbarui situs setelah deployment selesai.`
      )
    } catch (error) {
      console.error("[DELFORCES] Gagal menghapus media:", error)
      return reply(`❌ Gagal menghapus media: ${error.message || error}`)
    }
  }

  const mediaPath = getRequestedPath(m, text)
  if (!mediaPath || !VALID_MEDIA_PATH_PATTERN.test(mediaPath)) {
    return reply(
      "Reply pesan sukses upload bot dengan .delforces untuk memilih media yang akan dihapus."
    )
  }

  try {
    await sendDeleteConfirmation(m, context, mediaPath)
  } catch (error) {
    console.error("[DELFORCES] Gagal meminta konfirmasi hapus:", error)
    return reply(`Gagal menampilkan konfirmasi hapus: ${error.message || error}`)
  }
}

handler.help = ["delforces"]
handler.tags = ["owner"]
handler.command = ["delforces"]
handler.owner = true

export default handler
