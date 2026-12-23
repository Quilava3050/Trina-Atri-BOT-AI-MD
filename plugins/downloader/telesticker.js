import axios from 'axios'
import { Sticker, StickerTypes } from 'wa-sticker-formatter'

let handler = async (m, { sock, args, command, usedPrefix }) => {
  if (!args[0]) {
    return sock.sendMessage(m.chat, {
      text: `⚠️ Gunakan format: *${usedPrefix + command} <url_pack_telegram>*\n\nContoh:\n• ${usedPrefix + command} https://t.me/addstickers/SiniKenalan`
    }, { quoted: m })
  }

  const inputUrl = args[0]
  const apiKey = String(global.zansxart || '').trim()
  if (!apiKey) {
    return sock.sendMessage(m.chat, {
      text: '❌ API key Zansxart belum dikonfigurasi di global.zansxart.'
    }, { quoted: m })
  }

  try {
    await sock.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })

    // Panggil API Zansxart (retry kalau koneksi putus, mis. ECONNRESET)
    let data
    let lastErr
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await axios.get('https://api.zansxart.me/api/tools/telesticker', {
          params: { url: inputUrl },
          headers: { 'X-API-Key': apiKey },
          timeout: 60000
        })
        data = res.data
        break
      } catch (e) {
        lastErr = e
        // 4xx (selain 429) tidak akan berubah dengan retry
        const status = e.response?.status
        if (status && status >= 400 && status < 500 && status !== 429) break
        if (attempt < 3) await new Promise(r => setTimeout(r, 2000 * attempt))
      }
    }
    if (!data) throw lastErr

    // Normalisasi bentuk respons API
    let raw = data.result ?? data.data ?? data.stickers ?? []
    if (!Array.isArray(raw) && Array.isArray(raw?.stickers)) raw = raw.stickers
    if (!Array.isArray(raw)) raw = []

    const stickerUrls = raw
      .map(item => (typeof item === 'string' ? item : item?.url || item?.file_url || item?.link || item?.src))
      .filter(u => typeof u === 'string' && /^https?:\/\//i.test(u))

    if (!data.status || stickerUrls.length === 0) {
      await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } })
      return sock.sendMessage(m.chat, {
        text: `❌ Sticker pack tidak ditemukan atau URL salah.${data.message ? `\n${data.message}` : ''}`
      }, { quoted: m })
    }

    const packNameMatch = inputUrl.match(/addstickers\/([^/]+)/i)
    const packName = packNameMatch ? packNameMatch[1] : 'Telegram Pack'

    // Konversi tiap URL menjadi Buffer Stiker resmi WA; yang gagal dilewati
    const settled = await Promise.allSettled(
      stickerUrls.map(async (url) => {
        const sticker = new Sticker(url, {
          pack: packName,
          author: 'TRINA THE EXCLUSIVE AI',
          type: StickerTypes.FULL,
          quality: 70
        })
        const buffer = await sticker.toBuffer()
        return { data: buffer }
      })
    )
    const stickersPayload = settled
      .filter(r => r.status === 'fulfilled')
      .map(r => r.value)

    if (stickersPayload.length === 0) {
      throw new Error('Semua stiker gagal dikonversi.')
    }

    // Cover menggunakan buffer dari stiker pertama
    const coverBuffer = stickersPayload[0].data

    await sock.sendMessage(m.chat, {
      cover: coverBuffer,
      stickers: stickersPayload,
      name: `📦 ${packName}`,
      publisher: '🌟 TRINA THE EXCLUSIVE',
      description: `Downloaded via Telegram (${stickersPayload.length} stickers)`
    }, { quoted: m })

    await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } })

  } catch (err) {
    console.error("Error Telesticker Plugin:", err.response?.data || err.message)
    await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } })
    await sock.sendMessage(m.chat, {
      text: 'Terjadi kesalahan saat mengolah sticker dari Telegram.'
    }, { quoted: m })
  }
}

handler.help = ['telesticker <url>']
handler.tags = ['sticker']
handler.command = ['telesticker', 'tgsticker', 'stele']

export default handler
