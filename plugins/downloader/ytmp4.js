import axios from 'axios'

let handler = async (m, { sock, conn, text, usedPrefix, command }) => {
  const client = sock || conn || global.sock
  const input = text?.trim()

  if (!input) {
    return sock.sendMessage(m.chat, { 
      text: `⚠️ Masukkan URL YouTube!\n\nContoh:\n*${usedPrefix + command}* https://youtu.be/TM4UNT4HGfE` 
    }, { quoted: m })
  }

  await sock.sendMessage(m.chat, { text: '⏳ Sedang memproses dan mengunduh video...' }, { quoted: m })

  try {
    const apiKey = String(global.zansxart || '').trim()
    if (!apiKey) throw new Error('API key Zansxart belum dikonfigurasi.')

    const apiBase = String(global.APIs?.zansxart || 'https://api.zansxart.me').replace(/\/+$/, '')
    const apiResponse = await axios.get(`${apiBase}/api/download/ytmp4`, {
      params: { url: input },
      headers: { 'X-API-Key': apiKey },
      responseType: 'arraybuffer',
      timeout: 180000,
      maxContentLength: 500 * 1024 * 1024,
      maxBodyLength: 500 * 1024 * 1024
    })

    let videoBuffer = Buffer.from(apiResponse.data || [])
    let title = 'YouTube video'
    const apiContentType = String(apiResponse.headers?.['content-type'] || '').toLowerCase()

    if (apiContentType.includes('json') || videoBuffer.toString('utf8', 0, 1) === '{') {
      let payload
      try {
        payload = JSON.parse(videoBuffer.toString('utf8'))
      } catch {
        throw new Error('API Zansxart mengembalikan JSON yang tidak valid.')
      }

      const data = payload?.result || payload?.data || payload
      title = data?.title || payload?.title || title
      const downloadUrl = [
        typeof data === 'string' ? data : null,
        data?.downloadUrl,
        data?.download_url,
        data?.download,
        data?.video,
        data?.url,
        data?.link
      ].find(value => typeof value === 'string' && /^https:\/\//i.test(value))

      if (!downloadUrl) {
        throw new Error(payload?.message || payload?.error || 'API Zansxart tidak memberikan link video.')
      }

      const videoRes = await axios.get(downloadUrl, {
        responseType: 'arraybuffer',
        timeout: 180000,
        maxContentLength: 500 * 1024 * 1024,
        maxBodyLength: 500 * 1024 * 1024
      })
      videoBuffer = Buffer.from(videoRes.data || [])
    }

    if (
      videoBuffer.length < 12
      || videoBuffer.toString('ascii', 4, 8) !== 'ftyp'
    ) {
      throw new Error('Data yang diterima bukan file MP4 yang valid.')
    }

    const sizeInMB = videoBuffer.length / (1024 * 1024)

    const captionText = `Judul: ${title}\nUkuran file: ${sizeInMB.toFixed(2)} MB`

    if (sizeInMB > 20) {
      await client.sendMessage(m.chat, {
        document: videoBuffer,
        mimetype: 'video/mp4',
        fileName: 'youtube_video.mp4',
        caption: captionText
      }, { quoted: m })
    } else {
      await client.sendMessage(m.chat, {
        video: videoBuffer,
        mimetype: 'video/mp4',
        caption: captionText
      }, { quoted: m })
    }

  } catch (e) {
    console.error('[YTMP4 Error]:', e)
    const responseData = e.response?.data
    const responseText = Buffer.isBuffer(responseData) || responseData instanceof ArrayBuffer
      ? Buffer.from(responseData).toString('utf8').slice(0, 500)
      : responseData?.message || responseData
    await sock.sendMessage(m.chat, { 
      text: `❌ Gagal mengunduh video: ${responseText || e.message || e}` 
    }, { quoted: m })
  }
}

handler.help = ['ytmp4 <url>']
handler.tags = ['downloader']
handler.command = ['ytmp4', 'ytv', 'ytvideo']

export default handler