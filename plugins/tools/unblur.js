import axios from 'axios'
import { fileTypeFromBuffer } from 'file-type'
import sharp from 'sharp'

const UPSCALE_URL = 'https://api.zansxart.me/api/tools/upscale'
const UPLOAD_URL = 'https://put.icu/upload/'
const MAX_IMAGE_BYTES = 20 * 1024 * 1024

function getResponseMessage(data) {
  let payload = data
  if (Buffer.isBuffer(payload)) payload = payload.toString('utf8')
  if (typeof payload === 'string') {
    const text = payload.trim()
    try {
      payload = JSON.parse(text)
    } catch {
      return text.slice(0, 300)
    }
  }

  if (payload && typeof payload === 'object') {
    const message = payload.message || payload.error || payload._hint || payload.detail
    if (typeof message === 'string') return message.slice(0, 300)
  }
  return ''
}

async function uploadImage(buffer, mime) {
  const { data } = await axios.put(UPLOAD_URL, buffer, {
    headers: {
      'Content-Type': mime,
      Accept: 'application/json',
      'Linx-Expiry': '3600'
    },
    timeout: 30_000,
    maxBodyLength: Infinity
  })

  const url = typeof data === 'string'
    ? data.trim()
    : data?.direct_url || data?.url
  if (typeof url !== 'string' || !/^https:\/\/put\.icu\/[A-Za-z0-9._/-]+$/i.test(url)) {
    throw new Error('put.icu tidak mengembalikan URL file yang valid.')
  }
  return url
}

async function enhanceImage(buffer) {
  let normalizedBuffer
  try {
    const metadata = await sharp(buffer).metadata()
    if (!metadata.width || !metadata.height) {
      throw new Error('Dimensi gambar tidak terbaca.')
    }

    const image = sharp(buffer).rotate()
    normalizedBuffer = metadata.format === 'png' || metadata.hasAlpha
      ? await image.png().toBuffer()
      : await image.jpeg({ quality: 95 }).toBuffer()
  } catch (error) {
    throw new Error(`Gambar sumber tidak valid: ${error.message}`)
  }

  if (!normalizedBuffer.length) {
    throw new Error('Gagal menyiapkan gambar untuk diunggah.')
  }

  const imageType = await fileTypeFromBuffer(normalizedBuffer)
  if (!imageType?.mime.startsWith('image/')) {
    throw new Error('Gambar hasil normalisasi bukan file gambar yang valid.')
  }

  const imageUrl = await uploadImage(normalizedBuffer, imageType.mime)

  let response
  try {
    response = await axios.get(UPSCALE_URL, {
      params: { url: imageUrl.trim(), raw: true },
      headers: {
        'X-API-Key': String(global.zansxart).trim(),
        accept: 'image/*'
      },
      responseType: 'arraybuffer',
      timeout: 120_000,
      maxContentLength: MAX_IMAGE_BYTES,
      maxBodyLength: MAX_IMAGE_BYTES
    })
  } catch (error) {
    const detail = getResponseMessage(error.response?.data)
    const status = error.response?.status
    throw new Error(
      `API Zansxart gagal${status ? ` (HTTP ${status})` : ''}${detail ? `: ${detail}` : `: ${error.message}`}`
    )
  }

  const resultBuffer = Buffer.from(response.data || [])
  if (!resultBuffer.length) {
    throw new Error('API Zansxart mengembalikan gambar kosong.')
  }

  const resultType = await fileTypeFromBuffer(resultBuffer)
  if (!resultType?.mime.startsWith('image/')) {
    const contentType = String(response.headers?.['content-type'] || '').toLowerCase()
    if (contentType.includes('json') || contentType.startsWith('text/')) {
      let payload
      try {
        payload = JSON.parse(resultBuffer.toString('utf8'))
      } catch {
        throw new Error('API Zansxart tidak mengembalikan file gambar.')
      }
      throw new Error(payload?.message || payload?._hint || 'API Zansxart gagal memproses gambar.')
    }
    throw new Error('Respons API Zansxart bukan file gambar yang valid.')
  }

  return resultBuffer
}

let handler = async (m, { sock, usedPrefix, command }) => {
  const q = m.quoted ? m.quoted : m
  const mime = (q.msg || q).mimetype || q.mediaType || ''

  if (!/^image\/(png|jpe?g)$/i.test(mime)) {
    return sock.sendMessage(m.chat, {
      text: `Kirim / tag gambar dengan caption *${usedPrefix + command}*`
    }, { quoted: m })
  }

  if (!String(global.zansxart || '').trim()) {
    return sock.sendMessage(m.chat, {
      text: 'API key Zansxart belum dikonfigurasi. Atur global.zansxart terlebih dahulu.'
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

    const result = await enhanceImage(buffer)

    await sock.sendMessage(m.chat, {
      image: result,
      caption: '✨ Gambar berhasil dijernihkan'
    }, { quoted: m })

    await sock.sendMessage(m.chat, {
      react: { text: '✅', key: m.key }
    })
  } catch (e) {
    console.error('Gagal menjernihkan gambar:', {
      message: e.message
    })
    await sock.sendMessage(m.chat, {
      text: `❌ Gagal menjernihkan gambar: ${e.message.slice(0, 300)}`
    }, { quoted: m })
    await sock.sendMessage(m.chat, {
      react: { text: '❌', key: m.key }
    })
  }
}

handler.command = ['hd', 'jernih']
handler.help = ['hd', 'jernih']

export default handler
