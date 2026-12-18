import fs from "fs"

const getOwnerTarget = (m, args) => {
    const mentionedJid = m.mentionedJid?.[0]
    if (mentionedJid) return mentionedJid

    const numberArg = args?.join(" ").trim()
    if (numberArg && /^[+()\d.\s-]+$/.test(numberArg) && normalizeOwnerNumber(numberArg)) {
        return numberArg
    }

    if (!m.quoted) return null

    return m.quoted.key?.participantAlt ||
        m.quoted.key?.senderPn ||
        m.quoted.sender ||
        m.quoted.key?.participant ||
        m.quoted.participant ||
        m.msg?.contextInfo?.participant ||
        (!m.isGroup ? m.quoted.key?.remoteJid || m.quoted.chat : null)
}

const normalizeOwnerNumber = value => {
    const raw = String(value || "").trim()
    if (!raw || raw.endsWith("@lid")) return null
    if (raw.includes("@") && !raw.endsWith("@s.whatsapp.net")) return null

    const localPart = raw.split("@")[0].split(":")[0]
    const number = localPart.replace(/\D/g, "")
    return /^\d{7,15}$/.test(number) ? number : null
}

const normalizeOwnerJid = async (target, sock, m) => {
    if (!target) return null
    let value = String(target).trim()
    if (typeof sock.decodeJid === "function") {
        value = sock.decodeJid(value) || value
    }

    if (value.endsWith("@lid")) {
        const lidMapping = sock.signalRepository?.lidMapping || sock.lidMapping
        let mappedJid = null
        if (typeof lidMapping?.getPNForLID === "function") {
            try {
                mappedJid = await lidMapping.getPNForLID(value)
            } catch (error) {
                console.warn("[OWNER] Gagal resolve LID melalui mapping:", error?.message || error)
            }
        }
        const candidates = [mappedJid]

        if (sock.groupMetadata && m.isGroup) {
            try {
                const metadata = await sock.groupMetadata(m.chat)
                const participant = metadata.participants?.find(item =>
                    [item.lid, item.id, item.jid, item.phoneNumber].some(candidate => {
                        if (!candidate) return false
                        const candidateJid = typeof sock.decodeJid === "function"
                            ? sock.decodeJid(String(candidate)) || String(candidate)
                            : String(candidate)
                        return candidateJid === value
                    })
                )
                candidates.push(
                    participant?.jid,
                    participant?.phoneNumber,
                    participant?.full?.jid,
                    participant?.full?.phoneNumber
                )
            } catch (error) {
                console.warn("[OWNER] Gagal mencari peserta grup untuk LID:", error?.message || error)
            }
        }

        const phoneNumber = candidates
            .map(normalizeOwnerNumber)
            .find(Boolean)
        if (phoneNumber) return `${phoneNumber}@s.whatsapp.net`

        return null
    }

    const number = normalizeOwnerNumber(value)
    return number ? `${number}@s.whatsapp.net` : null
}

const handler = async (m, { sock, text, args, command, reply, owners, example }) => {

switch (command) {
case "listowner": case "listown": { 
if (m.isBaileys) return m.reply("ngapain 😂?")
if (owners.length < 1) return m.reply("Tidak ada owner tambahan")
let teks = `List Owner Tambahan:\n\n`
for (let i of owners) {
teks += `* ${i.split("@")[0]} (@${i.split("@")[0]})\n`
}
sock.sendMessage(m.chat, {text: teks, mentions: owners}, {quoted: m})
}
break

case "addowner": case "addown": { 
if (m.isBaileys) return m.reply("ngapain 😂?")
    try {
        const target = getOwnerTarget(m, args)
        if (!target) return reply(example(`nomor atau reply/tag pengguna`))
        const nomor = await normalizeOwnerJid(target, sock, m)
        if (!nomor) return reply("Tidak bisa mendapatkan nomor WhatsApp dari target tersebut.")
        const nomorBersih = normalizeOwnerNumber(nomor)
        const ceknya = await sock.onWhatsApp(nomorBersih)
        if (!ceknya?.some(result => result?.exists)) return reply(`Masukkan nomor yang valid dan terdaftar di WhatsApp!`)
        if (owners.some(owner => normalizeOwnerNumber(owner) === nomorBersih)) {
            return reply("Nomor sudah ada di daftar owner.")
        }
        owners.push(nomor)
        fs.writeFileSync("./data/owner.json", JSON.stringify(owners))
        return reply(`Berhasil menambahkan ${nomorBersih} ke daftar owner.`)
    } catch (error) {
        console.error("[OWNER] Gagal menambahkan owner:", error)
        return reply("❌ Gagal menyimpan owner baru.")
    }
}
break

case "delowner": case "delown": { 
if (m.isBaileys) return m.reply("ngapain 😂?")
    try {
        const target = getOwnerTarget(m, args)
        if (!target) return reply(example(`nomor atau reply/tag pengguna`))
        const nomor = await normalizeOwnerJid(target, sock, m)
        if (!nomor) return reply("Tidak bisa mendapatkan nomor WhatsApp dari target tersebut.")
        const nomorBersih = normalizeOwnerNumber(nomor)
        const ownerIndex = owners.findIndex(owner => normalizeOwnerNumber(owner) === nomorBersih)
        if (ownerIndex === -1) return reply("Nomor tidak ditemukan di daftar owner.")
        owners.splice(ownerIndex, 1)
        fs.writeFileSync("./data/owner.json", JSON.stringify(owners))
        return reply(`Berhasil menghapus ${nomorBersih} dari daftar owner.`)
    } catch (error) {
        console.error("[OWNER] Gagal menghapus owner:", error)
        return reply("❌ Gagal menyimpan perubahan daftar owner.")
    }
}
break
}

}

handler.command = [
"addown", 
"listown", 
"delown",
"addowner", 
"listowner", 
"delowner"
]
handler.owner = true

export default handler;