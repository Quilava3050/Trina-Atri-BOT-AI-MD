import axios from 'axios'
import { Sticker, StickerTypes } from 'wa-sticker-formatter'

const API_TIMEOUT = 60_000
const FILE_TIMEOUT = 45_000
const MAX_STICKER_BYTES = 5 * 1024 * 1024
const DOWNLOAD_CONCURRENCY = 5

const getApiError = data => {
  if (Buffer.isBuffer(data)) data = data.toString('utf8')
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch {
      return data.trim().slice(0, 300)
    }
  }
  return data?.message || data?.error || data?.hint || ''
}

const mapWithConcurrency = async (items, concurrency, mapper) => {
  const results = new Array(items.length)
  let nextIndex = 0
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++
        results[index] = await mapper(items[index], index)
      }
    }
  )
  await Promise.all(workers)
  return results
}

const isWebp = buffer =>
  buffer.length >= 12 &&
  buffer.toString('ascii', 0, 4) === 'RIFF' &&
  buffer.toString('ascii', 8, 12) === 'WEBP'

const handler = async (m, { sock, args, command, usedPrefix }) => {
  const inputUrl = args[0]?.trim()
  if (!inputUrl) {
    return sock.sendMessage(m.chat, {
      text: `⚠️ Gunakan format: *${usedPrefix + command} <url_pack_telegram>*\n\nContoh:\n• ${usedPrefix + command} https://t.me/addstickers/SiniKenalan`
    }, { quoted: m })
  }

  const apiKey = String(global.zansxart || '').trim()
  if (!apiKey) {
    return sock.sendMessage(m.chat, {
      text: '⚠️ API key Zansxart belum dikonfigurasi.'
    }, { quoted: m })
  }

  const apiBase = String(global.APIs?.zansxart || 'https://api.zansxart.me').replace(/\/+$/, '')
  const headers = { 'X-API-Key': apiKey }

  try {
    await sock.sendMessage(m.chat, { react: { text: '🕒', key: m.key } })

    const response = await axios.get(`${apiBase}/api/tools/telesticker`, {
      params: { url: inputUrl },
      headers,
      timeout: API_TIMEOUT
    })
    const payload = response.data
    const pack = payload?.result
    const stickers = pack?.stickers

    if (payload?.status !== true || !Array.isArray(stickers) || stickers.length === 0) {
      throw new Error(payload?.message || payload?.error || 'Sticker pack tidak ditemukan atau URL tidak valid.')
    }

    const unsupportedSticker = stickers.find(sticker => sticker.is_animated || sticker.is_video)
    if (unsupportedSticker) {
      throw new Error('Pack ini berisi stiker animasi/video; fitur saat ini hanya mendukung stiker statis.')
    }

    const stickerPayloads = await mapWithConcurrency(
      stickers,
      DOWNLOAD_CONCURRENCY,
      async (item, index) => {
        if (!item.file_id) {
          throw new Error(`Stiker ke-${index + 1} tidak memiliki file_id dari API.`)
        }

        let fileResponse
        try {
          fileResponse = await axios.get(`${apiBase}/api/tools/telesticker`, {
            params: { file_id: item.file_id },
            headers: { ...headers, Accept: 'image/webp' },
            responseType: 'arraybuffer',
            timeout: FILE_TIMEOUT,
            maxContentLength: MAX_STICKER_BYTES,
            maxBodyLength: MAX_STICKER_BYTES
          })
        } catch (error) {
          const detail = getApiError(error.response?.data) || error.message
          throw new Error(`Gagal mengunduh stiker ke-${index + 1}: ${detail}`)
        }

        const buffer = Buffer.from(fileResponse.data || [])
        if (!buffer.length || buffer.length > MAX_STICKER_BYTES || !isWebp(buffer)) {
          throw new Error(`API mengembalikan file stiker ke-${index + 1} yang kosong atau bukan WebP.`)
        }

        const sticker = new Sticker(buffer, {
          pack: pack.title || pack.name || 'Telegram Pack',
          author: 'TRINA THE EXCLUSIVE AI',
          type: StickerTypes.FULL,
          quality: 70
        })
        return { data: await sticker.toBuffer() }
      }
    )

    const packName = pack.title || pack.name || 'Telegram Pack'
    await sock.sendMessage(m.chat, {
      cover: stickerPayloads[0].data,
      stickers: stickerPayloads,
      name: `📦 ${packName}`,
      publisher: '🌟 TRINA THE EXCLUSIVE',
      description: `Downloaded via Telegram (${stickerPayloads.length} stickers)`
    }, { quoted: m })

    await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } })
  } catch (error) {
    console.error('[TELESTICKER] Gagal mengambil sticker pack:', error.response?.data || error.message)
    await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } })
    await sock.sendMessage(m.chat, {
      text: `❌ Gagal mengambil sticker pack: ${getApiError(error.response?.data) || error.message}`
    }, { quoted: m })
  }
}

handler.help = ['telesticker <url>']
handler.tags = ['sticker']
handler.command = ['telesticker', 'tgsticker', 'stele']

export default handler
