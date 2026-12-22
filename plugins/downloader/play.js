import yts from 'yt-search'
import { downloadYoutubeAudio } from '../../control/youtube-audio.js'

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
const MAX_TRACK_DURATION_SECONDS = 15 * 60

function sanitizeFilename(name = 'audio') {
  return name.replace(/[\\/:*?"<>|]+/g, '').slice(0, 100)
}

function isPlayableTrack(video) {
  if (!video?.title || !video?.url || video.live) return false

  const duration = Number(video.seconds)
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_TRACK_DURATION_SECONDS) {
    return false
  }

  try {
    const url = new URL(video.url)
    const host = url.hostname.toLowerCase()
    const isWatchVideo = [
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
      'music.youtube.com'
    ].includes(host) && url.pathname === '/watch' && url.searchParams.has('v')
    const isShortVideo = host === 'youtu.be' && url.pathname.length > 1

    return isWatchVideo || isShortVideo
  } catch {
    return false
  }
}

let handler = async (m, { sock, text, command, usedPrefix }) => {
  if (!text) return m.reply(`Penggunaan:\n${usedPrefix}${command} judul lagu`);

  m.reply("Mencari audio...");

  try {
    const { videos } = await yts({ query: text, userAgent: UA })
    if (!videos.length) return m.reply("Lagu tidak ditemukan.")

    const video = videos.find(isPlayableTrack)
    if (!video) {
      return m.reply("Tidak ditemukan lagu satuan berdurasi maksimal 15 menit. Coba gunakan judul yang lebih lengkap.")
    }

    const fileName = sanitizeFilename(video.title)

    const infoText = `Y O U T U B E  P L A Y\n` +
      `───────────────────\n` +
      `Title     : ${video.title}\n` +
      `Channel   : ${video.author.name}\n` +
      `Duration  : ${video.timestamp || video.duration}\n` +
      `Views     : ${video.views.toLocaleString()}\n` +
      `Uploaded  : ${video.ago}\n` +
      `URL       : ${video.url}\n` +
      `───────────────────`;

    const thumbResponse = await fetch(video.thumbnail, {
      headers: { "user-agent": UA }
    })
    if (!thumbResponse.ok) {
      throw new Error(`Gagal mengunduh thumbnail: HTTP ${thumbResponse.status}`)
    }
    const thumbnailBuffer = Buffer.from(await thumbResponse.arrayBuffer())
    if (!thumbnailBuffer.length) throw new Error("Thumbnail lagu kosong.")

    const audio = await downloadYoutubeAudio(video)

    await sock.relayMessage(m.chat, {
      extendedTextMessage: {
        text: infoText,
        matchedText: video.url,
        description: video.author.name,
        title: video.title,
        previewType: "NONE",
        jpegThumbnail: thumbnailBuffer
      }
    }, {});

    await sock.sendMessage(m.chat, {
      audio: audio.buffer,
      mimetype: "audio/mpeg",
      fileName: `${fileName}.mp3`,
      ptt: false
    }, { quoted: m });

  } catch (e) {
    console.error("[Play Error]:", e);
    m.reply("Terjadi kesalahan saat memproses audio.");
  }
}

handler.command = ['play', 'song', 'ytplay'];
export default handler;