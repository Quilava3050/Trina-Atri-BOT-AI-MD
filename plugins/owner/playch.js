import yts from "yt-search"
import crypto from "crypto"
import fs from "fs"
import { execFile } from "child_process"
import { promisify } from "util"
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg"
import { generateWaveform } from "../../control/lib/audio-waveform.js"
import { downloadYoutubeAudio } from "../../control/youtube-audio.js"

const execFileAsync = promisify(execFile)
const YT_SEARCH_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"

let handler = async (m, { sock, text, usedPrefix, command }) => {
  // Objek Fake Quote (fkontak)
  const fkontak = {
    key: {
      participant: "0@s.whatsapp.net",
      remoteJid: "status@broadcast"
    },
    message: {
      contactMessage: {
        displayName: global.namaOwner || "Owner",
        vcard: `BEGIN:VCARD\nVERSION:3.0\nN:;${global.namaOwner || "Owner"};;;\nFN:${global.namaOwner || "Owner"}\nEND:VCARD`
      }
    }
  }

  if (!text) return sock.sendMessage(m.chat, { 
    text: `*Contoh penggunaan:*\n› ${usedPrefix + command} judul lagu\n› ${usedPrefix + command} idch|judul lagu \n\n*Cara cek idch*\n› ${usedPrefix}idch link ch nya` 
  }, { quoted: fkontak })

  let targetChannel = global.idChannel
  let query = text

  if (text.includes("|")) {
    const [chan, judul] = text.split("|")
    if (chan.includes("@newsletter")) {
      targetChannel = chan.trim()
      query = judul.trim()
    }
  }

  await sock.sendMessage(m.chat, { text: "Wait..." }, { quoted: fkontak })

  const tmpMp3 = `./tmp_${crypto.randomUUID()}.mp3`
  const tmpOpus = `./tmp_${crypto.randomUUID()}.opus`

  try {
    const search = await yts({ query, userAgent: YT_SEARCH_USER_AGENT });
    const video = search.videos[0];
    
    if (!video) return sock.sendMessage(m.chat, { text: "❌ Lagu tidak ditemukan." }, { quoted: fkontak });

    const audio = await downloadYoutubeAudio(video)
    fs.writeFileSync(tmpMp3, audio.buffer);

    if (!fs.existsSync(tmpMp3)) return sock.sendMessage(m.chat, { text: "❌ Gagal mendownload." }, { quoted: fkontak })

    try {
      await execFileAsync(ffmpegInstaller.path, [
        "-y", "-i", tmpMp3, "-c:a", "libopus", "-b:a", "64k",
        "-vbr", "on", "-compression_level", "10", tmpOpus
      ], { maxBuffer: 10 * 1024 * 1024 })

      if (!fs.existsSync(tmpOpus)) throw new Error("Gagal konversi ke Opus")

      const buffer = fs.readFileSync(tmpOpus)
      const waveform = await generateWaveform(buffer)

      // Kirim audio ke channel tanpa externalAdReply (pakai contextInfo newsletter)
      await sock.sendMessage(targetChannel, {
        audio: buffer,
        mimetype: "audio/ogg; codecs=opus", 
        ptt: true,
        waveform,
        contextInfo: {
          forwardingScore: 9999,
          isForwarded: true,
          forwardedNewsletterMessageInfo: {
            newsletterJid: targetChannel,
            newsletterName: `🎵 ${audio.title || video.title}`,
            serverMessageId: -1
          }
        }
      })

      await sock.sendMessage(m.chat, { text: "Success send song to channel!" }, { quoted: fkontak })
    } catch (err) {
      console.error(err)
      await sock.sendMessage(m.chat, { text: "❌ Error saat konversi: " + err.message }, { quoted: fkontak })
    } finally {
      // Hapus semua file temporary
      if (fs.existsSync(tmpMp3)) fs.unlinkSync(tmpMp3)
      if (fs.existsSync(tmpOpus)) fs.unlinkSync(tmpOpus)
    }

  } catch (e) {
    console.error(e)
    await sock.sendMessage(m.chat, { text: `❌ Error: ${e.message}` }, { quoted: fkontak })
  }
}

handler.command = ["playch", "songch"]
handler.owner = true

export default handler