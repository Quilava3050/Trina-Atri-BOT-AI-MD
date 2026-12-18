import {
  addGalleryWhitelist,
  getGalleryUserAliases,
  listGalleryWhitelist,
  removeGalleryWhitelist
} from "../../control/memories-force.js"

const getTargetIds = (m, args) => {
  const ids = [
    ...(m.mentionedJid || []),
    m.quoted?.key?.participantAlt,
    m.quoted?.key?.senderPn,
    m.quoted?.sender,
    m.quoted?.key?.participant,
    m.quoted?.participant
  ].filter(Boolean)

  const number = args.join(" ").trim()
  if (number) ids.push(number)
  return ids
}

const handler = async (m, { sock, text, reply, isOwner }) => {
  if (!isOwner) return reply("Perintah ini hanya bisa digunakan owner bot.")

  const parts = String(text || "").trim().split(/\s+/).filter(Boolean)
  const firstPart = (parts[0] || "").toLowerCase()
  const action = ["add", "del", "list"].includes(firstPart)
    ? parts.shift().toLowerCase()
    : parts.length
      ? "add"
      : ""
  const args = parts

  if (!action) {
    return reply(
      `Cara pakai:\n` +
      `• .whiteclass <nomor atau @anggota>\n` +
      `• .whiteclass add @anggota\n` +
      `• .whiteclass del @anggota\n` +
      `• .whiteclass list\n` +
      `Bisa juga reply pesan anggota untuk add/del.`
    )
  }

  try {
    if (action.toLowerCase() === "list") {
      const entries = await listGalleryWhitelist()
      if (!entries.length) return reply("Whitelist upload masih kosong.")
      const list = entries.map((entry, index) =>
        `${index + 1}. ${entry.id.replace("@s.whatsapp.net", "").replace("@lid", " (LID)")}`
      ).join("\n")
      return reply(`Daftar whitelist upload:\n${list}`)
    }

    const aliases = await getGalleryUserAliases(sock, getTargetIds(m, args))
    if (!aliases.length) {
      return reply("Target tidak ditemukan. Tag/reply anggota atau masukkan nomor WhatsApp.")
    }

    if (action.toLowerCase() === "add") {
      const added = await addGalleryWhitelist(aliases)
      if (!added) return reply("Anggota itu sudah ada di whitelist.")

      const target = aliases.find(id => id.endsWith("@s.whatsapp.net")) ||
        aliases.find(id => id.endsWith("@lid"))
      if (!target) {
        return reply("Anggota berhasil didaftarkan, tetapi nomor WhatsApp untuk mengirim notifikasi tidak ditemukan.")
      }

      try {
        await sock.sendMessage(target, {
          text: "🎉 Selamat! Nomor kamu sudah terdaftar untuk meng-upload foto/video kenangan kelas. Gunakan .uptoforces lalu pilih kategori untuk mulai."
        })
      } catch (error) {
        console.error("[WHITECLASS] Gagal mengirim notifikasi DM:", error)
        return reply("Anggota berhasil didaftarkan, tetapi bot gagal mengirim notifikasi pribadi.")
      }
      return reply("Berhasil menambahkan anggota ke whitelist dan mengirim notifikasi pribadi.")
    }

    const removed = await removeGalleryWhitelist(aliases)
    return reply(removed ? "Berhasil menghapus anggota dari whitelist upload." : "Anggota tidak ditemukan di whitelist.")
  } catch (error) {
    console.error("[WHITECLASS] Gagal mengelola whitelist:", error)
    return reply(`Gagal mengelola whitelist: ${error.message || error}`)
  }
}

handler.command = ["whiteclass"]
handler.owner = true

export default handler
