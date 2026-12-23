import axios from 'axios'
import { Sticker, StickerTypes } from 'wa-sticker-formatter'

const ZANSXART_URL = 'https://api.zansxart.me/api/tools/telesticker'
const BOTCAHX_URL = 'https://api.botcahx.eu.org/api/download/telesticker'

async function fetchWithRetry(fn, attempts = 3) {
  let lastErr
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn()
    } catch (e) {
      lastErr = e
      const status = e.response?.status
      if (status && status >= 400 && status < 500 && status !== 429) break
      if (attempt < attempts) await new Promise(r => setTimeout(r, 2000 * attempt))
    }
  }
  throw lastErr
}

// Normalisasi respons API jadi daftar { url } atau { fileId }
function normalizeStickers(data) {
  let raw = data?.result ?? data?.data ?? data?.stickers ?? []
  if (!Array.isArray(raw) && Array.isArray(raw?.stickers)) raw = raw.stickers
  if (!Array.isArray(raw)) return []
  return raw
    .map(item => {
      if (typeof item === 'string') {
        return /^https?:\/\//i.test(item) ? { url: item } : { fileId: item }
      }
      const url = item?.url || item?.file_url || item?.link || item?.src
      if (url) return { url }
      const fileId = item?.file_id || item?.fileId || item?.id
      if (fileId) return { fileId: String(fileId) }
      return null
    })
    .filter(Boolean)
}

async function getStickersFromZansxart(inputUrl, apiKey) {
  const { data } = await fetchWithRetry(() => axios.get(ZANSXART_URL, {
    params: { url: inputUrl },
    headers: { 'X-API-Key': apiKey },
    timeout: 60000
  }), 2)
  if (!data?.status) {
    throw new Error(`API Zansxart: ${data?.message || 'respons tidak valid'}`)
  }
  const stickers = normalizeStickers(data)
  if (stickers.length === 0) throw new Error('API Zansxart: daftar stiker kosong')
  return stickers
}

async function getStickersFromBotcahx(inputUrl) {
  const { data } = await fetchWithRetry(() => axios.get(BOTCAHX_URL, {
    params: { apikey: global.btc, url: inputUrl },
    timeout: 30000
  }), 3)
  if (!data?.status) {
    throw new Error(`API Botcahx: ${data?.message || 'respons tidak valid'}`)
  }
  const stickers = normalizeStickers(data)
  if (stickers.length === 0) throw new Error('API Botcahx: daftar stiker kosong')
  return stickers
}

let handler = async (m, { sock, args, command, usedPrefix }) => {
  if (!args[0]) {
    return sock.sendMessage(m.chat, {
      text: `⚠️ Gunakan format: *${usedPrefix + command} <url_pack_telegram>*\n\nContoh:\n• ${usedPrefix + command} https://t.me/addstickers/SiniKenalan`
    }, { quoted: m })
  }

  const inputUrl = args[0]
  const apiKey = String(global.zansxart || '').trim()

  try {
    await sock.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })

    // Coba Zansxart dulu, kalau gagal (mis. endpoint inactive) fallback Botcahx
    let stickerEntries
    let lastErr
    if (apiKey) {
      try {
        stickerEntries = await getStickersFromZansxart(inputUrl, apiKey)
      } catch (e) {
        lastErr = e
        console.error('Telesticker Zansxart gagal, fallback Botcahx:', e.response?.data || e.message)
      }
    }
    if (!stickerEntries) {
      try {
        stickerEntries = await getStickersFromBotcahx(inputUrl)
      } catch (e) {
        lastErr = e
      }
    }
    if (!stickerEntries || stickerEntries.length === 0) throw lastErr || new Error('Sticker pack tidak ditemukan.')

    const packNameMatch = inputUrl.match(/addstickers\/([^/]+)/i)
    const packName = packNameMatch ? packNameMatch[1] : 'Telegram Pack'

    // Konversi tiap stiker menjadi Buffer resmi WA; yang gagal dilewati
    const settled = await Promise.allSettled(
      stickerEntries.map(async (entry) => {
        let source = entry.url
        if (!source && entry.fileId) {
          // Streaming file langsung lewat endpoint Zansxart
          const res = await axios.get(ZANSXART_URL, {
            params: { file_id: entry.fileId },
            headers: { 'X-API-Key': apiKey },
            responseType: 'arraybuffer',
            timeout: 60000
          })
          source = Buffer.from(res.data)
        }
        const sticker = new Sticker(source, {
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

    await sock.sendMessage(m.chat, {
      cover: stickersPayload[0].data,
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
