import { sendPairedMax } from '../../control/paired-max.js'

// Kirim ulang video/gambar kualitas Original (label MAX di klien yang
// mendukung), file utuh tanpa re-encode. Detail pasangan induk+anak
// ada di control/paired-max.js.
let handler = async (m, { sock, text, reply }) => {
  const q = m.quoted ? m.quoted : m
  const mime = (q.msg || q).mimetype || q.mediaType || ''
  const isVideo = q.mtype === 'videoMessage' || /^video\//.test(mime)
  const isImage = q.mtype === 'imageMessage' || /^image\//.test(mime)
  // Dokumen mp4/jpg/png/webp ikut di-MAX-kan. Audio/mp3 tidak,
  // karena tidak ada paired media ORIGINAL untuk audio.
  if (!isVideo && !isImage) {
    return reply('Balas video atau gambar untuk mengirim ulang kualitas Original (MAX).')
  }

  const type = isVideo ? 'video' : 'image'
  const caption = (text || '').trim() || q.caption || q.msg?.caption || ''

  try {
    const raw = await q.download()
    if (!raw?.length) throw new Error('Media kosong atau gagal diunduh.')

    // Video melewati prepareVideo di dalam sendPairedMax: faststart
    // dipastikan, file di atas batas / codec non-H.264 jatuh ke
    // dokumen biasa karena WhatsApp menolaknya sebagai media.
    await sendPairedMax(sock, m.chat, {
      type,
      buffer: raw,
      mimetype: mime || (isVideo ? 'video/mp4' : 'image/jpeg'),
      caption: caption || undefined,
      width: q.width || q.msg?.width || undefined,
      height: q.height || q.msg?.height || undefined,
      seconds: q.seconds || q.msg?.seconds || undefined,
      jpegThumbnail: q.jpegThumbnail || q.msg?.jpegThumbnail,
      quoted: q
    })
  } catch (e) {
    console.error('Gagal kirim MAX:', { message: e.message })
    await reply(`Gagal kirim MAX: ${String(e.message || e).slice(0, 300)}`)
  }
}

handler.help = ['vidmax', 'imgmax', 'max']
handler.tags = ['tools']
handler.command = ['vidmax', 'imgmax', 'max', 'hdmax']

export default handler
