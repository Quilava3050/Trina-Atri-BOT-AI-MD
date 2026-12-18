import { invalidateGroupAccessCache } from '../../control/group-access.js'

const parseGroupAccess = value => {
  if (!value) return null
  try {
    const parsed = JSON.parse(value)
    return parsed?.jid ? parsed : null
  } catch {
    return null
  }
}

const handler = async (m, { sock, text, command, usedPrefix, getSettings, db, reply }) => {
  const action = String(command || '').toLowerCase() === 'setaccessgroup'
    ? 'set'
    : String(command || '').toLowerCase() === 'clearaccessgroup'
      ? 'off'
      : String(text || '').trim().toLowerCase()

  if (action === 'set') {
    if (!m.isGroup) {
      return reply(`Jalankan perintah ini di dalam grup biasa yang ingin dijadikan grup verifikasi:\n${usedPrefix}groupaccess set`)
    }

    try {
      const metadata = await sock.groupMetadata(m.chat)
      if (!Array.isArray(metadata?.participants)) {
        throw new Error('Daftar anggota grup tidak tersedia.')
      }
      if (metadata.isCommunity || metadata.isCommunityAnnounce || metadata.linkedParent) {
        throw new Error('Pilih grup WhatsApp biasa, bukan komunitas atau grup yang tertaut ke komunitas.')
      }

      let inviteCode
      try {
        inviteCode = await sock.groupInviteCode(m.chat)
      } catch (error) {
        throw new Error(`Bot perlu menjadi admin agar tautan undangan dapat diambil: ${error.message || error}`)
      }
      if (!inviteCode) throw new Error('WhatsApp tidak mengembalikan tautan undangan grup.')

      const selectedGroup = {
        jid: m.chat,
        name: metadata.subject || m.chat,
        inviteUrl: `https://chat.whatsapp.com/${inviteCode}`
      }
      await db('settings', 'bot', 'groupAccess', JSON.stringify(selectedGroup))
      invalidateGroupAccessCache(m.chat)
      return reply(
        `✅ Grup verifikasi ditetapkan: *${selectedGroup.name}*\n` +
        `Tautan bergabung: ${selectedGroup.inviteUrl}\n` +
        `Anggota grup ini dapat menggunakan bot di chat pribadi maupun grup lain.\n` +
        `Pengaturan ini hanya bisa diubah oleh owner.`
      )
    } catch (error) {
      console.error('[GROUP ACCESS] Gagal menetapkan grup verifikasi:', error)
      return reply(`Gagal menetapkan grup verifikasi: ${error.message || error}`)
    }
  }

  if (['off', 'clear', 'disable'].includes(action)) {
    try {
      await db('settings', 'bot', 'groupAccess', '')
      return reply('✅ Pembatasan akses grup dinonaktifkan.')
    } catch (error) {
      console.error('[GROUP ACCESS] Gagal menonaktifkan pembatasan:', error)
      return reply(`Gagal menonaktifkan pembatasan: ${error.message || error}`)
    }
  }

  let groupAccess
  try {
    const settings = await getSettings()
    groupAccess = parseGroupAccess(settings.groupAccess)
  } catch (error) {
    console.error('[GROUP ACCESS] Gagal membaca pengaturan:', error)
    return reply('Gagal membaca pengaturan grup verifikasi.')
  }

  if (!groupAccess) {
    return reply(
      `Pembatasan akses belum aktif.\n` +
      `Tetapkan grup: ${usedPrefix}groupaccess set (di dalam grup tujuan)\n` +
      `Nonaktifkan: ${usedPrefix}groupaccess off`
    )
  }

  return reply(
    `Grup verifikasi aktif: *${groupAccess.name || 'Grup WhatsApp'}*\n` +
    `ID: ${groupAccess.jid}\n` +
    (groupAccess.inviteUrl
      ? `Tautan bergabung: ${groupAccess.inviteUrl}\n`
      : `Tautan belum tersimpan. Jalankan ${usedPrefix}groupaccess set di grup verifikasi untuk mengambilnya otomatis.\n`) +
    `Anggotanya dapat menggunakan bot di chat pribadi maupun grup lain.\n` +
    `Nonaktifkan: ${usedPrefix}groupaccess off`
  )
}

handler.help = ['groupaccess', 'groupaccess set', 'groupaccess off']
handler.tags = ['owner']
handler.command = ['groupaccess', 'setaccessgroup', 'clearaccessgroup','gpa']
handler.owner = true

export default handler
