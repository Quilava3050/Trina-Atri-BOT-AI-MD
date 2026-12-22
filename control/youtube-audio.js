import axios from 'axios'
import yts from 'yt-search'

const API_URL = 'https://api.zansxart.me/api/download/ytmp3'
const MAX_AUDIO_BYTES = 128 * 1024 * 1024
const MAX_TRACK_DURATION_SECONDS = 15 * 60
const YOUTUBE_HOSTS = new Set([
  'youtu.be',
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com'
])

function getErrorMessage(data) {
  let payload = data
  if (Buffer.isBuffer(payload)) payload = payload.toString('utf8')
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload)
    } catch {
      return payload.trim().slice(0, 300)
    }
  }
  return payload?.message || payload?.error || payload?.hint || ''
}

export async function resolveYoutubeVideo(input) {
  const query = String(input || '').trim()
  if (!query) throw new Error('Masukkan judul lagu atau URL YouTube.')

  if (/^https?:\/\//i.test(query)) {
    let url
    try {
      url = new URL(query)
    } catch {
      throw new Error('URL YouTube tidak valid.')
    }
    if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) {
      throw new Error('Tautan harus berasal dari YouTube.')
    }
    return { url: url.toString() }
  }

  const result = await yts(query)
  const video = result?.videos?.find(item =>
    item?.url &&
    item?.title &&
    !item.live &&
    Number.isFinite(Number(item.seconds)) &&
    Number(item.seconds) > 0 &&
    Number(item.seconds) <= MAX_TRACK_DURATION_SECONDS
  )
  if (!video) throw new Error('Video tidak ditemukan.')
  return video
}

export async function downloadYoutubeAudio(video) {
  const apiKey = String(global.zansxart || '').trim()
  if (!apiKey) throw new Error('API key Zansxart belum dikonfigurasi.')

  const url = typeof video === 'string' ? video : video?.url
  if (!url) throw new Error('URL video YouTube tidak tersedia.')

  let response
  try {
    response = await axios.get(API_URL, {
      params: { url },
      headers: { 'X-API-Key': apiKey },
      responseType: 'arraybuffer',
      timeout: 120_000,
      maxContentLength: MAX_AUDIO_BYTES,
      maxBodyLength: MAX_AUDIO_BYTES
    })
  } catch (error) {
    const detail = getErrorMessage(error.response?.data)
    const status = error.response?.status
    throw new Error(
      `API Zansxart gagal${status ? ` (HTTP ${status})` : ''}: ${detail || error.message}`
    )
  }

  const contentType = String(response.headers?.['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  const buffer = Buffer.from(response.data || [])

  if (contentType.includes('json') || contentType.startsWith('text/')) {
    throw new Error(`API Zansxart tidak mengembalikan audio: ${getErrorMessage(buffer) || 'respons bukan file audio'}`)
  }
  if (!contentType.startsWith('audio/') && contentType !== 'application/octet-stream') {
    throw new Error(`Tipe audio tidak didukung: ${contentType || 'tidak diketahui'}.`)
  }
  if (!buffer.length) throw new Error('Audio hasil unduhan kosong.')
  if (buffer.length > MAX_AUDIO_BYTES) {
    throw new Error('Audio melebihi batas ukuran 128 MiB.')
  }

  return {
    buffer,
    title: typeof video === 'object' ? video.title : undefined,
    duration: typeof video === 'object' ? video.seconds : undefined,
    thumbnail: typeof video === 'object' ? video.thumbnail : undefined,
    source: url
  }
}
