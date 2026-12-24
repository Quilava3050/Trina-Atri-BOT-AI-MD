import fs from 'fs/promises'
import path from 'path'
import { tmpdir } from 'os'
import { randomUUID } from 'crypto'
import { execFile } from 'child_process'
import { promisify } from 'util'
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg'

const execFileAsync = promisify(execFile)

const MAX_INPUT_BYTES = 50 * 1024 * 1024
const MAX_DURATION = 10

function clampNumber(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

const handler = async (m, { sock, args, usedPrefix, command }) => {
  const mediaMessage = m.quoted || m
  const mediaType = mediaMessage.mtype || ''
  const mime = (mediaMessage.msg || mediaMessage).mimetype || ''

  if (mediaType !== 'videoMessage' && !/^video\//.test(mime)) {
    return m.reply(
      `Reply video dengan ${usedPrefix + command} untuk mengubahnya jadi GIF.\n` +
      `Opsional: ${usedPrefix + command} <fps> <lebar>, contoh ${usedPrefix + command} 10 640`
    )
  }

  const fps = clampNumber(args[0], 10, 5, 24)
  const width = clampNumber(args[1], 480, 160, 1280)

  let inputPath
  let outputPath

  try {
    const input = await mediaMessage.download()
    if (!input?.length) throw new Error('Video tidak berhasil diunduh.')
    if (input.length > MAX_INPUT_BYTES) {
      throw new Error('Video terlalu besar, maksimal 50 MB.')
    }

    const tempId = randomUUID()
    inputPath = path.join(tmpdir(), `vid2gif-${tempId}.input`)
    outputPath = path.join(tmpdir(), `vid2gif-${tempId}.gif`)
    await fs.writeFile(inputPath, input)

    await execFileAsync(ffmpegInstaller.path, [
      '-y',
      '-t', String(MAX_DURATION),
      '-i', inputPath,
      '-an',
      '-vf',
      `fps=${fps},scale='min(${width},iw)':-2:flags=lanczos,` +
        'split[a][b];[a]palettegen=max_colors=160[p];' +
        '[b][p]paletteuse=dither=bayer:bayer_scale=3',
      '-loop', '0',
      outputPath
    ])

    const gif = await fs.readFile(outputPath)
    const sizeMb = (gif.length / 1024 / 1024).toFixed(2)

    await sock.sendMessage(m.chat, {
      document: gif,
      mimetype: 'image/gif',
      fileName: 'vid2gif.gif',
      caption:
        `Konversi video ke GIF selesai.\n` +
        `FPS: ${fps}\n` +
        `Lebar maks: ${width}px\n` +
        `Durasi maks: ${MAX_DURATION} detik\n` +
        `Ukuran: ${sizeMb} MB`
    }, { quoted: m })
  } catch (error) {
    console.error('[VID2GIF] Conversion failed:', error)
    await m.reply(`Gagal mengonversi video ke GIF: ${error.message || error}`)
  } finally {
    await Promise.all([
      inputPath && fs.rm(inputPath, { force: true }),
      outputPath && fs.rm(outputPath, { force: true })
    ].filter(Boolean))
  }
}

handler.help = ['vid2gif']
handler.tags = ['tools']
handler.command = ['vid2gif', 'togif', 'videotogif']

export default handler
