// Kirim media format dual upload induk+anak file utuh (label MAX):
// anak di-upload dulu untuk dapat hash, hash ditanam ke induk, induk
// dikirim berlabel SD, anak dikirim berlabel Original dengan
// association ke induk. Induk dan anak memakai buffer utuh yang sama.
//
// Semua video yang lewat di sini melewati `prepareVideo` lebih dulu:
//   - atom `moov` dipastikan di depan (faststart), kalau tidak WhatsApp
//     menolak dengan "file video bermasalah";
//   - file di atas MAX_SEND_BYTES atau codec non-H.264 dikirim sebagai
//     dokumen, bukan media.
//
// Adaptasi dari lib paired-max Zapo untuk bot ini:
//   - conn.prepareMedia -> prepareWAMessageMedia + sock.waUploadToServer
//     (pola yang sama dengan fitur saudio);
//   - pengiriman induk/anak lewat sock.relayMessage, karena payload
//     mentah { imageMessage } / { videoMessage } tidak bisa lewat
//     sock.sendMessage (akan dianggap media tidak valid);
//   - pairedMediaType ditanam di contextInfo media, bukan di opsi
//     sendMessage, karena opsi contextInfo diabaikan itsliaaa.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg'
import {
  prepareWAMessageMedia,
  generateMessageIDV2,
  jidNormalizedUser
} from '@whiskeysockets/baileys'

// Batas server MAX terukur: 199 MiB lolos, 200 MiB ditolak (BAD_FILE_SIZE).
// Dipakai 190 MB supaya ada ruang aman; lebih 1 byte pun jadi file.
export const MAX_SEND_BYTES = 190 * 1024 * 1024

// WhatsApp resmi hanya memutar H.264 (avc1/avc3) + AAC.
export const PLAYABLE_CODECS = new Set(['avc1', 'avc3'])

export function formatBytes(n) {
  const value = Number(n) || 0
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(2)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${value} B`
}

// Folder kerja di temp/ root server (disk asli, ter-exclude dari
// githubsync), bukan tmpdir: video 190 MB butuh ruang in+out (~2x)
// dan /tmp bisa berupa tmpfs kecil yang cepat ENOSPC.
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeWorkDir(prefix) {
  const dir = path.join(ROOT_DIR, 'temp', `${prefix}${randomBytes(8).toString('hex')}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function topLevelBoxes(buffer) {
  const out = []
  let i = 0
  while (i + 8 <= buffer.length) {
    let size = buffer.readUInt32BE(i)
    const type = buffer.toString('ascii', i + 4, i + 8)
    if (size === 1 && i + 16 <= buffer.length) size = Number(buffer.readBigUInt64BE(i + 8))
    if (size === 0) { out.push({ type, start: i, size: buffer.length - i }); break }
    if (size < 8 || i + size > buffer.length) break
    out.push({ type, start: i, size })
    i += size
  }
  return out
}

/** True kalau `moov` sudah berada sebelum `mdat` (siap streaming). */
export function isFaststart(buffer) {
  const boxes = topLevelBoxes(buffer)
  const moov = boxes.findIndex(b => b.type === 'moov')
  const mdat = boxes.findIndex(b => b.type === 'mdat')
  if (moov === -1 || mdat === -1) return true
  return moov < mdat
}

/**
 * fourcc codec TRACK VIDEO, atau null bila tak terbaca.
 * Wajib memeriksa tiap `trak` lewat handler `hdlr`: sebagian file TikTok
 * menaruh track audio di depan, sehingga membaca `stsd` pertama menghasilkan
 * 'mp4a' dan video H.264 biasa salah dianggap tidak bisa diputar.
 */
export function videoCodec(buffer) {
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf'])

  const children = (start, end) => {
    const out = []
    let i = start
    while (i + 8 <= end) {
      const size = buffer.readUInt32BE(i)
      const type = buffer.toString('ascii', i + 4, i + 8)
      if (size < 8 || i + size > end) break
      out.push({ type, start: i, size })
      i += size
    }
    return out
  }

  const find = (type, start, end, found = []) => {
    for (const box of children(start, end)) {
      if (box.type === type) found.push(box)
      if (containers.has(box.type)) find(type, box.start + 8, box.start + box.size, found)
    }
    return found
  }

  // `moov` selalu berada di level teratas, jadi cukup satu pass di sini
  // daripada menelusuri seluruh isi file untuk mencarinya.
  const moov = children(0, buffer.length).find(box => box.type === 'moov')
  if (!moov) return null

  for (const trak of children(moov.start + 8, moov.start + moov.size)) {
    if (trak.type !== 'trak') continue

    // Satu lintasan per trak: hdlr dan stsd dicari sekaligus, tanpa rekursi
    // yang memindai subtree yang sama dua kali.
    let hdlr = null
    let stsd = null
    const pending = [[trak.start + 8, trak.start + trak.size]]
    while (pending.length && (!hdlr || !stsd)) {
      const [start, end] = pending.pop()
      for (const box of children(start, end)) {
        if (box.type === 'hdlr') hdlr = hdlr || box
        else if (box.type === 'stsd') stsd = stsd || box
        else if (containers.has(box.type)) pending.push([box.start + 8, box.start + box.size])
      }
    }

    if (!hdlr) continue
    // hdlr: version/flags(4) + pre_defined(4) + handler_type(4)
    const handler = buffer.toString('ascii', hdlr.start + 16, hdlr.start + 20)
    if (handler !== 'vide') continue
    if (!stsd) continue
    // stsd: version/flags(4) + entry_count(4) + entry size(4) + fourcc(4)
    return buffer.toString('ascii', stsd.start + 20, stsd.start + 24)
  }
  return null
}

function runFfmpeg(args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    let stderr = ''
    let settled = false
    const child = spawn(ffmpegInstaller.path, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      reject(new Error('ffmpeg timeout'))
    }, timeoutMs)
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-1500) })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) {
        const tail = stderr.trim().split('\n').slice(-2).join(' ')
        return reject(new Error(`ffmpeg gagal: ${tail || `exit ${code}`}`))
      }
      resolve()
    })
  })
}

/** Pindahkan `moov` ke depan tanpa transcode. Gagal = pakai buffer asli. */
export async function ensureFaststart(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 1024) return buffer
  if (isFaststart(buffer)) return buffer

  const dir = makeWorkDir('faststart-')
  const inPath = path.join(dir, 'in.mp4')
  const outPath = path.join(dir, 'out.mp4')
  try {
    fs.writeFileSync(inPath, buffer)
    await runFfmpeg(['-y', '-loglevel', 'error', '-i', inPath, '-c', 'copy', '-movflags', '+faststart', outPath])
    if (!fs.existsSync(outPath)) return buffer
    const fixed = fs.readFileSync(outPath)
    return fixed.length > 1024 ? fixed : buffer
  } catch (error) {
    console.error('[faststart] gagal, pakai file asli:', error.message)
    return buffer
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Siapkan satu video sebelum dikirim.
 * Mengembalikan { buffer, asDocument, reason, codec, size }.
 * asDocument true berarti kirim sebagai file, bukan media.
 */
export async function prepareVideo(buffer) {
  const size = buffer?.length || 0
  const codec = videoCodec(buffer)

  if (size > MAX_SEND_BYTES) {
    return { buffer, asDocument: true, reason: `${formatBytes(size)} di atas ${formatBytes(MAX_SEND_BYTES)}, jadi dikirim sebagai file.`, codec, size }
  }
  if (codec && !PLAYABLE_CODECS.has(codec)) {
    return { buffer, asDocument: true, reason: `Codec ${codec} tidak didukung pemutar WhatsApp, jadi dikirim sebagai file.`, codec, size }
  }

  const muxed = await ensureFaststart(buffer)
  if (muxed.length > MAX_SEND_BYTES) {
    return { buffer: muxed, asDocument: true, reason: `${formatBytes(muxed.length)} di atas ${formatBytes(MAX_SEND_BYTES)}, jadi dikirim sebagai file.`, codec, size: muxed.length }
  }
  return { buffer: muxed, asDocument: false, reason: null, codec, size: muxed.length }
}

export const PAIRED = {
  video: { parent: 1, child: 13, association: 23 },
  image: { parent: 3, child: 14, association: 24 }
}

const DEFAULT_MIMETYPE = {
  video: 'video/mp4',
  image: 'image/jpeg',
  audio: 'audio/mpeg',
  document: 'application/octet-stream'
}

const DEFAULT_FILENAME = {
  video: 'video.mp4',
  image: 'image.jpg',
  audio: 'audio.mp3',
  document: 'file'
}

function toBuffer(value) {
  if (!value) return undefined
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) return Buffer.from(value)
  if (typeof value === 'object') return Buffer.from(Object.values(value))
  return undefined
}

function mediaTypeOf(opts) {
  if (opts.type === 'image' || opts.type === 'video' || opts.type === 'audio' || opts.type === 'document') {
    return opts.type
  }
  const mime = String(opts.mimetype || '')
  if (/^image\//.test(mime)) return 'image'
  if (/^video\//.test(mime)) return 'video'
  if (/^audio\//.test(mime)) return 'audio'
  return 'document'
}

// sharp hanya fallback bila metadata gambar kosong: baca dimensi dan
// buat thumbnail kecil. Tidak pernah mengubah isi buffer yang dikirim.
// Import dinamis di dalam fungsi: binary sharp bisa absen di sebagian
// runtime; kegagalan fallback berarti lanjut tanpa metadata, bukan crash.
export async function imageMeta(buffer, width, height, jpegThumbnail) {
  let w = Number(width) || 0
  let h = Number(height) || 0
  let thumb = toBuffer(jpegThumbnail)
  if (!w || !h || !thumb) {
    let sharp = null
    try {
      sharp = (await import('sharp')).default
    } catch {}
    if (sharp) {
      try {
        const meta = await sharp(buffer).metadata()
        w = w || meta.width || 0
        h = h || meta.height || 0
        if (!thumb) {
          thumb = await sharp(buffer)
            .resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 70 })
            .toBuffer()
        }
      } catch {}
    }
  }
  return { width: w || undefined, height: h || undefined, seconds: undefined, jpegThumbnail: thumb }
}

// Thumbnail kecil dari URL (dipakai plugin YouTube untuk jpegThumbnail video).
// sharp diimpor dinamis; semua kegagalan menghasilkan undefined, bukan throw.
export async function fetchThumbnail(url, size = 320) {
  if (!url) return undefined
  try {
    const res = await fetch(url)
    if (!res.ok) return undefined
    const buf = Buffer.from(await res.arrayBuffer())
    const sharp = (await import('sharp')).default
    return await sharp(buf)
      .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 70 })
      .toBuffer()
  } catch {
    return undefined
  }
}

async function metaFor(type, buffer, opts) {
  if (type === 'image') return imageMeta(buffer, opts.width, opts.height, opts.jpegThumbnail)
  return {
    width: Number(opts.width) || undefined,
    height: Number(opts.height) || undefined,
    jpegThumbnail: toBuffer(opts.jpegThumbnail)
  }
}

// contextInfo dibangun manual karena pengiriman lewat relayMessage
// melewati generateWAMessageFromContent yang biasanya mengisi
// quoted/mentions. pairedMediaType WAJIB di sini: opsi contextInfo
// pada sendMessage/relayMessage diabaikan itsliaaa.
function buildContextInfo(sock, jid, opts, pairedMediaType, extra = {}) {
  const contextInfo = { ...extra, pairedMediaType }

  if (Array.isArray(opts.mentions) && opts.mentions.length) {
    contextInfo.mentionedJid = opts.mentions
  }

  const quoted = opts.quoted
  if (quoted?.key?.id && quoted.message) {
    const participant = quoted.key.fromMe
      ? sock.user?.id
      : quoted.participant || quoted.key.participant || quoted.key.remoteJid
    if (participant) contextInfo.participant = jidNormalizedUser(participant)
    contextInfo.stanzaId = quoted.key.id
    contextInfo.quotedMessage = quoted.message
    if (quoted.key.remoteJid && jid !== quoted.key.remoteJid) {
      contextInfo.remoteJid = quoted.key.remoteJid
    }
  }

  return contextInfo
}

function parentKeyOf(sock, jid, messageId) {
  const key = { remoteJid: jid, fromMe: true, id: messageId }
  if (jid.endsWith('@g.us') && sock.user?.id) {
    key.participant = jidNormalizedUser(sock.user.id)
  }
  return key
}

// Pola anak+anak: SATU upload saja. Descriptor hasil upload anak dipakai
// ulang untuk induk (clone dangkal) dengan hash anak tertanam sebagai
// midQuality — isinya memang file yang sama persis, jadi upload kedua
// mubazir. Terbukti bekerja dan jauh lebih ringan daripada upload ganda
// apalagi transcode ffmpeg.
async function preparePair(sock, type, buffer, opts, mimetype, meta) {
  const childRaw = await prepareWAMessageMedia({
    [type]: buffer,
    mimetype,
    caption: opts.caption || undefined,
    width: meta.width,
    height: meta.height,
    seconds: type === 'video' ? Number(opts.seconds) || undefined : undefined,
    jpegThumbnail: meta.jpegThumbnail
  }, { upload: sock.waUploadToServer })
  const childMedia = childRaw?.[`${type}Message`]
  if (!childMedia?.fileSha256) throw new Error('Upload anak tidak mengembalikan fileSha256.')

  const parentMedia = { ...childMedia, midQualityFileSha256: childMedia.fileSha256 }
  if (childMedia.fileEncSha256) parentMedia.midQualityFileEncSha256 = childMedia.fileEncSha256
  const parentRaw = { [`${type}Message`]: parentMedia }

  return { childRaw, childMedia, parentRaw, parentMedia }
}

/**
 * Kirim video/gambar sebagai pasangan induk SD + anak Original (MAX).
 * - type 'video'/'image': satu upload dipakai induk+anak (file utuh)
 * - type 'audio': satu pesan audio biasa, tanpa MAX
 * - selain itu: satu pesan dokumen biasa, tanpa MAX
 * Mengembalikan key pesan anak yang terkirim.
 */
export async function sendPairedMax(sock, jid, opts = {}) {
  const type = mediaTypeOf(opts)
  const buffer = toBuffer(opts.buffer)
  if (!buffer?.length) throw new Error('Media kosong.')
  const mimetype = opts.mimetype || DEFAULT_MIMETYPE[type]
  const quoted = opts.quoted
  const mentions = opts.mentions

  if (type === 'audio') {
    const sent = await sock.sendMessage(jid, {
      audio: buffer,
      mimetype,
      fileName: opts.fileName || undefined,
      ptt: opts.ptt || false,
      caption: opts.caption || undefined
    }, { quoted, mentions })
    return sent?.key
  }

  if (type !== 'video' && type !== 'image') {
    const sent = await sock.sendMessage(jid, {
      document: buffer,
      mimetype,
      fileName: opts.fileName || DEFAULT_FILENAME.document,
      caption: opts.caption || undefined
    }, { quoted, mentions })
    return sent?.key
  }

  // Video: pastikan faststart, patuhi batas ukuran dan codec.
  let media = buffer
  if (type === 'video') {
    const prepared = await prepareVideo(buffer)
    if (prepared.asDocument) {
      const fileName = opts.fileName || `${opts.basename || 'video'}.mp4`
      const sent = await sock.sendMessage(jid, {
        document: prepared.buffer,
        mimetype,
        fileName,
        caption: opts.caption ? `${opts.caption}\n${prepared.reason}` : prepared.reason
      }, { quoted, mentions })
      return sent?.key
    }
    media = prepared.buffer
  }

  const meta = await metaFor(type, media, opts)
  const { childRaw, childMedia, parentRaw, parentMedia } = await preparePair(sock, type, media, opts, mimetype, meta)
  const paired = PAIRED[type]

  // Induk berlabel SD, isi file utuh. ID dibuat sendiri karena
  // relayMessage tidak mengembalikan key, padahal key induk
  // dibutuhkan anak untuk association.
  parentMedia.contextInfo = buildContextInfo(sock, jid, opts, paired.parent)
  const parentId = generateMessageIDV2(sock.user?.id)
  await sock.relayMessage(jid, parentRaw, { messageId: parentId })

  // Anak MAX yang sudah ter-upload, diasosiasikan ke induk.
  // messageContextInfo itu field level Message, sejajar videoMessage/
  // imageMessage, BUKAN di dalam mediaMessage-nya.
  childMedia.contextInfo = buildContextInfo(sock, jid, opts, paired.child)
  childRaw.messageContextInfo = {
    messageAssociation: {
      associationType: paired.association,
      parentMessageKey: parentKeyOf(sock, jid, parentId)
    }
  }
  const childId = generateMessageIDV2(sock.user?.id)
  await sock.relayMessage(jid, childRaw, { messageId: childId })
  return parentKeyOf(sock, jid, childId)
}

/**
 * Versi status grup: pola sama, tiap kiriman dibungkus
 * groupStatusMessageV2 dan dikirim lewat relayMessage.
 * Audio/dokumen dikirim sebagai pesan biasa ke grup, tanpa MAX.
 * Mengembalikan key pesan anak yang terkirim.
 */
export async function sendGroupStatusPairedMax(sock, groupJid, opts = {}) {
  const type = mediaTypeOf(opts)
  const buffer = toBuffer(opts.buffer)
  if (!buffer?.length) throw new Error('Media kosong.')

  if (type !== 'video' && type !== 'image') {
    return sendPairedMax(sock, groupJid, opts)
  }

  const mimetype = opts.mimetype || DEFAULT_MIMETYPE[type]

  // Video: pastikan faststart, patuhi batas ukuran dan codec.
  let media = buffer
  if (type === 'video') {
    const prepared = await prepareVideo(buffer)
    if (prepared.asDocument) {
      const fileName = opts.fileName || `${opts.basename || 'video'}.mp4`
      const sent = await sock.sendMessage(groupJid, {
        document: prepared.buffer,
        mimetype,
        fileName,
        caption: opts.caption ? `${opts.caption}\n${prepared.reason}` : prepared.reason
      }, { quoted: opts.quoted, mentions: opts.mentions })
      return sent?.key
    }
    media = prepared.buffer
  }

  const meta = await metaFor(type, media, opts)
  const { childMedia, parentMedia } = await preparePair(sock, type, media, opts, mimetype, meta)
  const paired = PAIRED[type]

  parentMedia.contextInfo = buildContextInfo(sock, groupJid, opts, paired.parent, { isGroupStatus: true })
  const parentMessage = {
    groupStatusMessageV2: {
      message: { [`${type}Message`]: parentMedia }
    }
  }
  const parentId = generateMessageIDV2(sock.user?.id)
  await sock.relayMessage(groupJid, parentMessage, { messageId: parentId })

  childMedia.contextInfo = buildContextInfo(sock, groupJid, opts, paired.child, { isGroupStatus: true })
  const childId = generateMessageIDV2(sock.user?.id)
  const childMessage = {
    groupStatusMessageV2: {
      message: { [`${type}Message`]: childMedia }
    },
    messageContextInfo: {
      messageAssociation: {
        associationType: paired.association,
        parentMessageKey: parentKeyOf(sock, groupJid, parentId)
      }
    }
  }
  await sock.relayMessage(groupJid, childMessage, { messageId: childId })
  return parentKeyOf(sock, groupJid, childId)
}

export default { sendPairedMax, sendGroupStatusPairedMax, PAIRED, fetchThumbnail, imageMeta }
