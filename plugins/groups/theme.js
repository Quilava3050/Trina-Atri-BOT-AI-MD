 /*
 * Plugin: Tema & Wallpaper Grup (All Members)
 * Support: Warna Hex, Preset Bubble, Foto, ViewOnce, Dokumen Gambar & URL
 * Baileys implementation used by this bot
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
        downloadContentFromMessage,
        generateMessageIDV2,
        generateWAMessageFromContent,
        proto
} from '@whiskeysockets/baileys'

const COLOR_PRESETS = {
        pink: 'ff69b4',
        biru: '1e90ff',
        ungu: '9b59b6',
        hitam: '121212',
        hijau: '2ecc71',
        merah: 'e74c3c',
        kuning: 'f1c40f',
        oren: 'e67e22',
        putih: 'f5f6fa'
}

const BUBBLE_FAMILIES = {
        default: 'Default',
        'whatsapp-green': 'WhatsApp-Green',
        'pearl-indigo': 'Pearl-Indigo',
        'tyrian-purple': 'Tyrian-Purple',
        'sunset-orange': 'Sunset-Orange',
        'merino-teal': 'Merino-Teal',
        'royal-blue': 'Royal-Blue',
        'dark-cerulean': 'Dark-Cerulean',
        'charcoal-green': 'Charcoal-Green',
        'persian-plum': 'Persian-Plum',
        'dune-mono': 'Dune-Mono',
        'default-blue': 'Default-Blue',
        'default-mono': 'Default-Mono',
        'sky-blue': 'Sky-Blue',
        brown: 'Brown',
        cream: 'Cream',
        emerald: 'Emerald',
        lemon: 'Lemon',
        lime: 'Lime',
        pink: 'Pink',
        red: 'Red',
        'sunrise-orange': 'Sunrise-Orange',
        'warm-yellow': 'Warm-Yellow'
}

const MINIMAL_BUBBLES = new Set(['pearl-indigo', 'default-blue', 'default-mono', 'sky-blue'])
const BUBBLE_PRESETS = Object.freeze(Object.entries(BUBBLE_FAMILIES).reduce((presets, [key, id]) => {
        presets[key] = id
        if (key !== 'default') presets[`${key}-tonal`] = `${id}@Tonal`
        if (MINIMAL_BUBBLES.has(key)) presets[`${key}-minimal`] = `${id}@Minimal`
        return presets
}, {}))

const normId = (jid) => String(jid || '').split('@')[0].split(':')[0]

const parseBubbleArgument = text => {
        const optionMatch = text.match(/(?:^|\s)--bubble(?:=|\s+)([^\s]+)/i)
        if (optionMatch) {
                return {
                        text: text.replace(optionMatch[0], ' ').trim(),
                        bubble: optionMatch[1]
                }
        }

        const explicitMatch = text.match(/^bubble(?:\s+|[:=])(.+)$/i)
        if (explicitMatch) return { text: '', bubble: explicitMatch[1].trim() }
        if (/^bubble$/i.test(text)) return { text: '', bubble: '' }
        return { text, bubble: null }
}

const writeRandomPadMax16 = message => {
        const padLength = 16 - (message.length % 16)
        const padding = crypto.randomBytes(padLength)
        padding[padding.length - 1] = padLength
        return Buffer.concat([message, padding])
}

const findImageMedia = (obj, depth = 0, hintType = '') => {
        if (!obj || typeof obj !== 'object' || depth > 7) return null

        if (obj.imageMessage) return findImageMedia(obj.imageMessage, depth + 1, 'image')
        if (obj.documentMessage && /^image\//i.test(obj.documentMessage.mimetype || '')) {
                return findImageMedia(obj.documentMessage, depth + 1, 'document')
        }
        if (obj.viewOnceMessage?.message) return findImageMedia(obj.viewOnceMessage.message, depth + 1, hintType)
        if (obj.viewOnceMessageV2?.message) return findImageMedia(obj.viewOnceMessageV2.message, depth + 1, hintType)
        if (obj.viewOnceMessageV2Extension?.message) {
                return findImageMedia(obj.viewOnceMessageV2Extension.message, depth + 1, hintType)
        }
        if (obj.ephemeralMessage?.message) return findImageMedia(obj.ephemeralMessage.message, depth + 1, hintType)
        if (obj.documentWithCaptionMessage?.message) {
                return findImageMedia(obj.documentWithCaptionMessage.message, depth + 1, 'document')
        }
        if (obj.editedMessage?.message) return findImageMedia(obj.editedMessage.message, depth + 1, hintType)

        if (obj.msg && typeof obj.msg === 'object') {
                const mtype = String(obj.mtype || '')
                const nextHint = /image/i.test(mtype) ? 'image' : /document/i.test(mtype) ? 'document' : hintType
                const found = findImageMedia(obj.msg, depth + 1, nextHint)
                if (found) return found
        }

        if (obj.message && typeof obj.message === 'object') {
                const found = findImageMedia(obj.message, depth + 1, hintType)
                if (found) return found
        }

        if (obj.fakeObj?.message && typeof obj.fakeObj.message === 'object') {
                const found = findImageMedia(obj.fakeObj.message, depth + 1, hintType)
                if (found) return found
        }

        if (obj.mediaKey && (obj.directPath || obj.url)) {
                const mime = String(obj.mimetype || '')
                if (hintType === 'image' || /^image\//i.test(mime)) {
                        const dlType = hintType || (mime && !/^image\/(jpeg|jpg|png|webp)$/i.test(mime) ? 'document' : 'image')
                        return { media: obj, dlType }
                }
        }

        return null
}

const extractMediaTarget = (m) => {
        if (m.quoted) {
                const foundQuoted = findImageMedia(m.quoted)
                if (foundQuoted) return { holder: m.quoted, ...foundQuoted }
        }
        const foundSelf = findImageMedia(m)
        if (foundSelf) return { holder: m, ...foundSelf }
        return null
}

const getMediaBuffer = async (sock, target) => {
        const { holder, media, dlType } = target

        if (typeof holder?.download === 'function') {
                const buf = await holder.download().catch(() => null)
                if (Buffer.isBuffer(buf) && buf.length) return buf
        }
        if (typeof sock?.downloadM === 'function' && holder) {
                const buf = await sock.downloadM(holder).catch(() => null)
                if (Buffer.isBuffer(buf) && buf.length) return buf
        }

        const stream = await downloadContentFromMessage(media, dlType)
        const chunks = []
        for await (const chunk of stream) chunks.push(chunk)
        return Buffer.concat(chunks)
}

const fetchUrlBuffer = async (url) => {
        const res = await fetch(url)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const ctype = res.headers.get('content-type') || ''
        if (!/^image\//i.test(ctype)) throw new Error('URL bukan file gambar')
        return Buffer.from(await res.arrayBuffer())
}

const encryptChatWallpaper = (imgBuf) => {
        const mediaKey = crypto.randomBytes(32)
        const expanded = Buffer.from(
                crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(32), Buffer.from('WhatsApp Chat Wallpaper Keys'), 112)
        )
        const iv = expanded.subarray(0, 16)
        const cipherKey = expanded.subarray(16, 48)
        const macKey = expanded.subarray(48, 80)

        const cipher = crypto.createCipheriv('aes-256-cbc', cipherKey, iv)
        const enc = Buffer.concat([cipher.update(imgBuf), cipher.final()])
        const mac = crypto.createHmac('sha256', macKey).update(Buffer.concat([iv, enc])).digest().subarray(0, 10)
        const encFile = Buffer.concat([enc, mac])

        return {
                encFile,
                mediaKey,
                fileSha256: crypto.createHash('sha256').update(imgBuf).digest(),
                fileEncSha256: crypto.createHash('sha256').update(encFile).digest()
        }
}

const uploadDirectWallpaperMms = async (sock, encFile, fileEncSha256) => {
        const mediaConn =
                (await sock.refreshMediaConn?.(false).catch(() => null)) ||
                (await sock.refreshMediaConn?.(true).catch(() => null))
        const auth = mediaConn?.auth
        const hosts = mediaConn?.hosts?.length ? mediaConn.hosts : [{ hostname: 'mmg.whatsapp.net' }]
        if (!auth) return null

        const token = fileEncSha256.toString('base64url')

        for (const h of hosts) {
                const host = h.hostname || h
                const url = `https://${host}/mms/chat-wallpaper-image/${encodeURIComponent(token)}?auth=${encodeURIComponent(auth)}&token=${encodeURIComponent(token)}`
                try {
                        const res = await fetch(url, {
                                method: 'POST',
                                headers: {
                                        'Content-Type': 'application/octet-stream',
                                        Origin: 'https://web.whatsapp.com'
                                },
                                body: encFile
                        })
                        if (!res.ok) continue
                        const json = await res.json().catch(() => null)
                        const directPath = json?.direct_path || json?.directPath
                        if (directPath) return directPath
                } catch {}
        }

        return null
}

const uploadWallpaper = async (sock, imgBuf) => {
        const { encFile, mediaKey, fileSha256, fileEncSha256 } = encryptChatWallpaper(imgBuf)

        const directMmsPath = await uploadDirectWallpaperMms(sock, encFile, fileEncSha256)
        if (directMmsPath) {
                return {
                        directPath: directMmsPath,
                        mediaKey,
                        fileEncSha256,
                        fileSha256
                }
        }

        const tmpFile = path.join(os.tmpdir(), `wp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.enc`)
        try {
                fs.writeFileSync(tmpFile, encFile)
                if (typeof sock.waUploadToServer !== 'function') {
                        throw new Error('Uploader Baileys tidak tersedia')
                }

                const up = await sock.waUploadToServer(fs.createReadStream(tmpFile), {
                        fileEncSha256B64: fileEncSha256.toString('base64'),
                        mediaType: 'image'
                })

                if (!up?.directPath) {
                        throw new Error('Server CDN tidak mengembalikan directPath')
                }

                return {
                        directPath: up.directPath,
                        mediaKey,
                        fileEncSha256,
                        fileSha256
                }
        } finally {
                if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
        }
}

const encodeVarint = value => {
        let remaining = BigInt(value)
        const bytes = []
        while (remaining > 0x7fn) {
                bytes.push(Number(remaining & 0x7fn) | 0x80)
                remaining >>= 7n
        }
        bytes.push(Number(remaining))
        return Buffer.from(bytes)
}

const encodeFieldVarint = (field, value) =>
        Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(value)])

const encodeFieldBytes = (field, value) => {
        const bytes = Buffer.from(value)
        return Buffer.concat([
                encodeVarint((field << 3) | 2),
                encodeVarint(bytes.length),
                bytes
        ])
}

const encodeFieldFixed32 = (field, value) => {
        const bytes = Buffer.alloc(4)
        bytes.writeUInt32LE(value >>> 0)
        return Buffer.concat([encodeVarint((field << 3) | 5), bytes])
}

const encodeFieldFloat = (field, value) => {
        const bytes = Buffer.alloc(4)
        bytes.writeFloatLE(value)
        return Buffer.concat([encodeVarint((field << 3) | 5), bytes])
}

const encodeChatThemePayload = (themeObj) => {
        const ChatThemeSetting = proto?.Message?.ChatThemeSetting
        if (ChatThemeSetting?.encode) {
                return ChatThemeSetting.encode(ChatThemeSetting.create(themeObj)).finish()
        }

        const fields = [
                encodeFieldVarint(1, themeObj.settingTimestampMs || Date.now())
        ]
        if (themeObj.clearTheme) {
                fields.push(encodeFieldVarint(2, 1))
        } else {
                if (themeObj.solidColor) {
                        const { backgroundLightArgb, backgroundDarkArgb, isDoodleEnabled = true } = themeObj.solidColor
                        const color = Buffer.concat([
                                encodeFieldFixed32(1, backgroundLightArgb),
                                encodeFieldFixed32(2, backgroundDarkArgb),
                                encodeFieldVarint(3, isDoodleEnabled ? 1 : 0)
                        ])
                        fields.push(encodeFieldBytes(11, color))
                }
                if (themeObj.customImage) {
                        const { directPath, mediaKey, fileEncSha256, fileSha256, dimLevel = 0 } = themeObj.customImage
                        const image = Buffer.concat([
                                encodeFieldBytes(1, Buffer.from(directPath, 'utf8')),
                                encodeFieldBytes(2, mediaKey),
                                encodeFieldBytes(3, fileEncSha256),
                                encodeFieldBytes(4, fileSha256),
                                encodeFieldFloat(5, dimLevel)
                        ])
                        fields.push(encodeFieldBytes(13, image))
                }
        }
        if (themeObj.colorSchemeId) fields.push(encodeFieldBytes(3, Buffer.from(themeObj.colorSchemeId, 'utf8')))
        return Buffer.concat(fields)
}

const sendBubbleMenu = async (sock, m, usedPrefix, command) => {
        const sections = [
                {
                        title: 'Bubble populer',
                        rows: ['royal-blue', 'pearl-indigo', 'whatsapp-green', 'tyrian-purple', 'pink', 'default-blue'].map(key => ({
                                title: BUBBLE_PRESETS[key],
                                description: `Gunakan preset ${key}`,
                                id: `${usedPrefix}${command} bubble ${key}`
                        }))
                },
                {
                        title: 'Versi tonal',
                        rows: Object.keys(BUBBLE_PRESETS)
                                .filter(key => key.endsWith('-tonal'))
                                .slice(0, 20)
                                .map(key => ({
                                        title: BUBBLE_PRESETS[key],
                                        description: `Gunakan preset ${key}`,
                                        id: `${usedPrefix}${command} bubble ${key}`
                                }))
                },
                {
                        title: 'Versi minimal',
                        rows: Object.keys(BUBBLE_PRESETS)
                                .filter(key => key.endsWith('-minimal'))
                                .map(key => ({
                                        title: BUBBLE_PRESETS[key],
                                        description: `Gunakan preset ${key}`,
                                        id: `${usedPrefix}${command} bubble ${key}`
                                }))
                },
                {
                        title: 'Bubble dasar',
                        rows: Object.entries(BUBBLE_FAMILIES).map(([key, label]) => ({
                                title: label,
                                description: `Gunakan preset ${key}`,
                                id: `${usedPrefix}${command} bubble ${key}`
                        }))
                }
        ]

        const menu = generateWAMessageFromContent(m.chat, {
                interactiveMessage: {
                        body: { text: 'Pilih gaya bubble grup. Pesan pilihan ini akan langsung menerapkan bubble yang dipilih.' },
                        footer: { text: 'Menu Bubble Tema Grup' },
                        nativeFlowMessage: {
                                buttons: [{
                                        name: 'single_select',
                                        buttonParamsJson: JSON.stringify({
                                                title: 'Pilih Bubble',
                                                sections
                                        })
                                }]
                        }
                }
        }, { quoted: m })

        await sock.relayMessage(m.chat, menu.message, { messageId: menu.key.id })
}

const handler = async (m, { sock, text, reply, usedPrefix, command, isOwner }) => {
        if (!m.chat.endsWith('@g.us')) {
                return reply('❌ Perintah ini hanya bisa digunakan di dalam grup yaa~')
        }

        const meta = await sock.groupMetadata(m.chat).catch(() => null)
        if (!meta) return reply('❌ Gagal mengambil metadata grup~')

        const senderNum = normId(m.sender || m.key?.participant)
        const me = sock.authState?.creds?.me || sock.user || {}
        const botIds = new Set([normId(me.id), normId(me.lid)].filter(Boolean))

        const isSenderAdmin = meta.participants?.some(
                (p) => (normId(p.id) === senderNum || normId(p.lid) === senderNum) && (p.admin === 'admin' || p.admin === 'superadmin')
        )
        const isBotAdmin = meta.participants?.some(
                (p) => (botIds.has(normId(p.id)) || botIds.has(normId(p.lid))) && (p.admin === 'admin' || p.admin === 'superadmin')
        )

        if (!isSenderAdmin && !isOwner) {
                return reply('❌ Khusus Admin Grup atau Owner yang bisa mengganti tema grup yaa~')
        }

        if (meta.restrict && !isBotAdmin) {
                return reply('❌ Jadikan bot sebagai Admin Grup dulu supaya bisa mengubah tema grup~')
        }

        const parsedBubble = parseBubbleArgument((text || '').trim())
        const q = parsedBubble.text
        const bubbleKey = parsedBubble.bubble?.toLowerCase().replace(/[\s_@]+/g, '-')
        const bubbleId = bubbleKey ? BUBBLE_PRESETS[bubbleKey] : null
        const mediaTarget = extractMediaTarget(m)
        const urlMatch = q.match(/^(https?:\/\/\S+)$/i)

        if (parsedBubble.bubble === '' || q.toLowerCase() === 'bubbles') {
                await sendBubbleMenu(sock, m, usedPrefix, command)
                return
        }

        if (parsedBubble.bubble && !bubbleId) {
                return reply(`❌ Preset bubble tidak dikenal. Ketik ${usedPrefix}${command} bubbles untuk melihat daftar.`)
        }

        if (!q && !mediaTarget && !bubbleId) {
                return reply(
                        `🎨 *GANTI TEMA & WALLPAPER GRUP*\n\n` +
                        `• *Warna Hex:* ${usedPrefix}${command} #ff69b4\n` +
                        `• *Warna Cepat:* ${usedPrefix}${command} pink\n` +
                        `  _(pink, biru, ungu, hitam, hijau, merah, kuning, oren, putih)_\n` +
                        `• *Bubble:* ${usedPrefix}${command} bubble royal-blue\n` +
                        `• *Pilih Bubble:* ${usedPrefix}${command} bubble _(buka menu)_\n` +
                        `• *Gabungkan bubble:* tambahkan \`--bubble pink-tonal\` ke warna atau wallpaper\n` +
                        `• *Daftar bubble:* ${usedPrefix}${command} bubbles\n` +
                        `• *Wallpaper Foto:* Reply/kirim foto, dokumen gambar, atau link foto + ${usedPrefix}${command}\n` +
                        `• *Reset Bawaan:* ${usedPrefix}${command} reset\n\n` +
                        `✨ ${global.wm || 'By Nimzz'}`
                )
        }

        if (bubbleId && /^(reset|hapus|clear|limpar)$/i.test(q)) {
                return reply('❌ Bubble tidak bisa digabungkan dengan reset tema.')
        }

        await sock.sendMessage(m.chat, { react: { text: '⏳', key: m.key } }).catch(() => {})

        try {
                const themePayload = { settingTimestampMs: Date.now() }
                const presetHex = COLOR_PRESETS[q.toLowerCase()]
                const hexInput = presetHex || (/^#?[0-9a-f]{6}$/i.test(q) ? q.replace('#', '') : null)
                let modeLabel = ''

                if (/^(reset|hapus|clear|limpar)$/i.test(q)) {
                        themePayload.clearTheme = true
                        modeLabel = 'Reset ke tema bawaan'
                } else if (hexInput) {
                        const cor = (0xff000000 | parseInt(hexInput, 16)) >>> 0
                        themePayload.solidColor = {
                                backgroundLightArgb: cor,
                                backgroundDarkArgb: cor,
                                isDoodleEnabled: true
                        }
                        modeLabel = `Warna #${hexInput.toUpperCase()}`
                } else if (mediaTarget || urlMatch) {
                        const imgBuf = mediaTarget
                                ? await getMediaBuffer(sock, mediaTarget)
                                : await fetchUrlBuffer(urlMatch[1])

                        if (!Buffer.isBuffer(imgBuf) || !imgBuf.length) {
                                throw new Error('Buffer gambar kosong atau gagal diunduh')
                        }

                        const up = await uploadWallpaper(sock, imgBuf)
                        themePayload.customImage = {
                                directPath: up.directPath,
                                mediaKey: up.mediaKey,
                                fileEncSha256: up.fileEncSha256,
                                fileSha256: up.fileSha256,
                                dimLevel: 0
                        }
                        modeLabel = mediaTarget ? `Wallpaper (${mediaTarget.dlType})` : 'Wallpaper dari URL'
                } else if (bubbleId && !q) {
                        modeLabel = `Bubble ${bubbleId}`
                } else {
                        return reply(
                                `Format tidak dikenali~ Gunakan warna, wallpaper, \`${usedPrefix}${command} bubble royal-blue\`, atau \`${usedPrefix}${command} reset\`.`
                        )
                }

                if (bubbleId) {
                        themePayload.colorSchemeId = bubbleId
                        if (q) modeLabel += ` + Bubble ${bubbleId}`
                }

                const themeBytes = encodeChatThemePayload(themePayload)
                const msg = encodeFieldBytes(12, Buffer.concat([
                        encodeFieldVarint(2, 34),
                        encodeFieldBytes(30, themeBytes)
                ]))

                const modo = meta.addressingMode || 'lid'
                const meId = modo === 'lid' && me.lid ? me.lid : me.id
                if (!meId) throw new Error('ID akun bot tidak tersedia untuk enkripsi grup')
                if (typeof sock.sendNode !== 'function') throw new Error('Metode pengiriman node Baileys tidak tersedia')
                const { ciphertext } = await sock.signalRepository.encryptGroupMessage({
                        group: m.chat,
                        data: writeRandomPadMax16(msg),
                        meId
                })

                await sock.sendNode({
                        tag: 'message',
                        attrs: {
                                id: generateMessageIDV2(me.id),
                                to: m.chat,
                                type: 'media',
                                addressing_mode: modo
                        },
                        content: [
                                {
                                        tag: 'enc',
                                        attrs: {
                                                v: '2',
                                                type: 'skmsg',
                                                mediatype: 'chat_theme'
                                        },
                                        content: ciphertext
                                }
                        ]
                })

                await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {})
                return reply(`✅ Berhasil mengubah tema grup!\n🎨 *Tema:* ${modeLabel}\n\n✨ ${global.wm || 'By Nimzz'}`)
        } catch (err) {
                await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {})
                return reply(`❌ Gagal mengubah tema grup:\n${err.message}`)
        }
}

handler.command = ['tema', 'settema', 'theme', 'temagc']
handler.help = [
        'tema <warna|reset|foto|url>',
        'tema bubble <preset>',
        'tema bubbles',
        'tema <warna|url> --bubble <preset>'
]
handler.tags = ['groups']
handler.group = true
handler.admin = true

export default handler