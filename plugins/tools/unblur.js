import { render } from 'wink-ai'
import { sendPairedMax } from '../../control/paired-max.js'

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const TIMEOUT_MS = 180_000

// .hd            -> AI UHD (default, hasil paling jernih)
// .hd 2k|4k|8k  -> super resolution gear Wink
// .hd anime      -> anime repair
function pickFeature(text) {
  const arg = String(text || '').trim().toLowerCase()
  if (['2k', '4k', '8k', '1080p'].includes(arg)) {
    return { feature: 'super-res', gear: arg }
  }
  if (arg === 'anime') return { feature: 'anime-repair' }
  return { feature: 'ai-uhd' }
}

function withTimeout(promise, ms) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Proses HD kelamaan, coba lagi nanti.')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function enhanceOnce(buffer, options) {
  const res = await withTimeout(render(buffer, options), TIMEOUT_MS)
  const url = res?.result?.media_data
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) {
    throw new Error('Wink tidak mengembalikan URL hasil.')
  }
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Gagal mengunduh hasil HD (HTTP ${response.status}).`)
  const result = Buffer.from(await response.arrayBuffer())
  if (!result.length || result.length > MAX_IMAGE_BYTES) {
    throw new Error('Hasil HD kosong atau terlalu besar.')
  }
  const profiles = res.result.media_profiles || {}
  return {
    buffer: result,
    width: profiles.media_data_width,
    height: profiles.media_data_height
  }
}

async function enhanceImage(buffer, text) {
  const options = pickFeature(text)
  try {
    return await enhanceOnce(buffer, options)
  } catch (error) {
    // AI UHD lagi antri/error di server Wink: jatuh ke super-res 4k
    if (options.feature !== 'ai-uhd') throw error
    return enhanceOnce(buffer, { feature: 'super-res', gear: '4k' })
  }
}

let handler = async (m, { sock, usedPrefix, command, text }) => {
  const q = m.quoted ? m.quoted : m
  const mime = (q.msg || q).mimetype || q.mediaType || ''

  if (!/^image\/(png|jpe?g|webp)$/i.test(mime)) {
    return sock.sendMessage(m.chat, {
      text: `Kirim / tag gambar dengan caption *${usedPrefix + command}*\nPilihan: *${usedPrefix + command} 4k* untuk super resolution, *${usedPrefix + command} anime* untuk gambar anime.`
    }, { quoted: m })
  }

  try {
    await sock.sendMessage(m.chat, {
      react: { text: '⏳', key: m.key }
    })

    const buffer = await q.download()
    if (!Buffer.isBuffer(buffer) || !buffer.length) {
      throw new Error('Gagal mengunduh gambar dari WhatsApp.')
    }
    if (buffer.length > MAX_IMAGE_BYTES) {
      throw new Error('Gambar terlalu besar, maksimal 20 MB.')
    }

    const result = await enhanceImage(buffer, text)
    const size = result.width && result.height ? ` (${result.width}x${result.height})` : ''
    const caption = `Gambar berhasil dijernihkan${size}`

    // Hasil HD dikirim sebagai pasangan MAX (induk SD + anak Original,
    // buffer utuh tanpa kompresi dari sisi bot) supaya ada label MAX.
    // Kalau jalur MAX gagal, jatuh ke kirim gambar biasa seperti
    // sebelumnya supaya fitur tidak mati.
    try {
      await sendPairedMax(sock, m.chat, {
        type: 'image',
        buffer: result.buffer,
        mimetype: 'image/jpeg',
        caption,
        width: result.width || undefined,
        height: result.height || undefined,
        quoted: m
      })
    } catch (maxError) {
      console.error('Kirim MAX gagal, jatuh ke gambar biasa:', {
        message: maxError.message
      })
      await sock.sendMessage(m.chat, {
        image: result.buffer,
        caption
      }, { quoted: m })
    }

    await sock.sendMessage(m.chat, {
      react: { text: '✅', key: m.key }
    })
  } catch (e) {
    console.error('Gagal menjernihkan gambar:', {
      message: e.message
    })
    await sock.sendMessage(m.chat, {
      text: `Gagal menjernihkan gambar: ${String(e.message).slice(0, 300)}`
    }, { quoted: m })
    await sock.sendMessage(m.chat, {
      react: { text: '❌', key: m.key }
    })
  }
}

handler.command = ['hd', 'jernih']
handler.help = ['hd', 'jernih']

export default handler
