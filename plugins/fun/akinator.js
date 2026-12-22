import axios from 'axios'
import { generateWAMessageFromContent } from '@whiskeysockets/baileys'

const API_TIMEOUT = 30_000
const PENDING_THEME_TTL = 5 * 60_000

const themes = {
  karakter: { id: 1, label: 'Karakter' },
  objek: { id: 2, label: 'Benda' },
  hewan: { id: 14, label: 'Hewan' }
}

const answerOptions = [
  { label: 'Ya', answer: 0 },
  { label: 'Tidak', answer: 1 },
  { label: 'Tidak tahu', answer: 2 },
  { label: 'Mungkin ya', answer: 3 },
  { label: 'Mungkin tidak', answer: 4 }
]

const requestAkinator = async (params) => {
  const apiKey = String(global.zansxart || '').trim()
  if (!apiKey) throw new Error('API key Zansxart belum dikonfigurasi.')

  const apiBase = String(global.APIs?.zansxart || 'https://api.zansxart.me').replace(/\/+$/, '')
  try {
    const response = await axios.get(`${apiBase}/api/game/akinator`, {
      params,
      headers: { 'X-API-Key': apiKey },
      timeout: API_TIMEOUT
    })
    const payload = response.data
    if (payload?.status !== true) {
      throw new Error(payload?.message || payload?.error || 'API Akinator menolak permintaan.')
    }
    if (params.action !== 'end' && !payload.data) {
      throw new Error('API Akinator tidak mengembalikan data permainan.')
    }
    return payload.data
  } catch (error) {
    const status = error.response?.status
    const detail = error.response?.data?.message || error.response?.data?.error
    throw new Error(
      `Gagal menghubungi API Akinator${status ? ` (HTTP ${status})` : ''}: ${detail || error.message}`
    )
  }
}

const getGuess = (data) => {
  const candidates = [data.guess, data.character, data.winResult, data.result, data]
  const guess = candidates.find(candidate =>
    candidate && typeof candidate === 'object' &&
    (candidate.name || candidate.title || candidate.characterName)
  )
  if (!guess) throw new Error('API menandai tebakan benar tetapi tidak menyertakan nama karakter.')

  return {
    name: String(guess.name || guess.title || guess.characterName),
    description: String(guess.description || guess.desc || 'Tidak ada deskripsi.'),
    pictureUrl: guess.pictureUrl || guess.picture_url || guess.imageUrl ||
      guess.image_url || guess.picture || guess.photoUrl || guess.photo_url ||
      guess.image || guess.photo || null
  }
}

const sendThemeSelection = async (sock, m, usedPrefix, command) => {
  const rows = [
    { title: 'Karakter', description: 'Tebak karakter', id: `${usedPrefix + command} tema karakter` },
    { title: 'Benda', description: 'Tebak benda', id: `${usedPrefix + command} tema objek` },
    { title: 'Hewan', description: 'Tebak hewan', id: `${usedPrefix + command} tema hewan` }
  ]
  const message = generateWAMessageFromContent(m.chat, {
    interactiveMessage: {
      body: { text: '🎮 *Akinator - Pilih Tema*\n\nPilih jenis yang ingin ditebak.' },
      footer: { text: 'Pilih salah satu tema untuk memulai.' },
      nativeFlowMessage: {
        buttons: [{
          name: 'single_select',
          buttonParamsJson: JSON.stringify({
            title: 'Pilih tema',
            sections: [{ title: 'Tema permainan', rows }]
          })
        }],
        messageParamsJson: '{}',
        messageVersion: 1
      }
    }
  }, { quoted: m })

  await sock.relayMessage(m.chat, message.message, { messageId: message.key.id })
}

const sendQuestion = async (sock, m, aki, usedPrefix, command) => {
  const rows = answerOptions.map(({ label, answer }) => ({
    title: label,
    id: `${usedPrefix + command} ${answer}`
  }))
  if (aki.answers.length > 0) {
    rows.push({
      title: 'Kembali',
      description: 'Batalkan jawaban terakhir',
      id: `${usedPrefix + command} kembali`
    })
  }
  rows.push({
    title: 'Akhiri permainan',
    id: `${usedPrefix + command} keluar`
  })

  const progression = Number(aki.progression)
  const message = generateWAMessageFromContent(m.chat, {
    interactiveMessage: {
      body: {
        text: `🎮 *Akinator - ${aki.themeName}*\n\n🧠 *Pertanyaan ${aki.answers.length + 1}:* ${aki.question}\n📊 *Progress:* ${progression.toFixed(2)}%\n\nPilih jawaban dari daftar di bawah.`
      },
      footer: { text: 'Akinator · Pilih salah satu jawaban' },
      nativeFlowMessage: {
        buttons: [{
          name: 'single_select',
          buttonParamsJson: JSON.stringify({
            title: 'Pilih jawaban',
            sections: [{ title: 'Jawaban', rows }]
          })
        }],
        messageParamsJson: '{}',
        messageVersion: 1
      }
    }
  }, { quoted: m })

  await sock.relayMessage(m.chat, message.message, { messageId: message.key.id })
}

const sendGuess = async (sock, m, aki, usedPrefix, command) => {
  const rows = [
    { title: 'Benar, akhiri permainan', id: `${usedPrefix + command} benar` },
    { title: 'Salah, akhiri permainan', id: `${usedPrefix + command} salah` },
    { title: 'Akhiri permainan', id: `${usedPrefix + command} keluar` }
  ]
  const message = generateWAMessageFromContent(m.chat, {
    interactiveMessage: {
      body: {
        text: `🎉 *Akinator punya tebakan!*\n\n📛 *${aki.guess.name}*\n📝 ${aki.guess.description}\n\nTebakan Akinator benar?`
      },
      footer: { text: 'API Akinator tidak menyediakan aksi untuk melanjutkan setelah tebakan salah.' },
      nativeFlowMessage: {
        buttons: [{
          name: 'single_select',
          buttonParamsJson: JSON.stringify({
            title: 'Pilih tindakan',
            sections: [{ title: 'Konfirmasi tebakan', rows }]
          })
        }],
        messageParamsJson: '{}',
        messageVersion: 1
      }
    }
  }, { quoted: m })

  await sock.relayMessage(m.chat, message.message, { messageId: message.key.id })
}

const handler = async (m, { sock, args, usedPrefix, command }) => {
  const fkontak = {
    key: {
      participant: '0@s.whatsapp.net',
      remoteJid: 'status@broadcast'
    },
    message: {
      contactMessage: {
        displayName: global.namaOwner || 'Owner',
        vcard: `BEGIN:VCARD\nVERSION:3.0\nN:;${global.namaOwner || 'Owner'};;;\nFN:${global.namaOwner || 'Owner'}\nEND:VCARD`
      }
    }
  }
  const input = args[0]?.toLowerCase()
  const user = global.db?.data?.users?.[m.sender]
  const sessionKey = `${m.chat}:${m.sender}`
  sock.akinator = sock.akinator || {}
  sock.akinatorPending = sock.akinatorPending || {}

  if (!input) {
    return sock.sendMessage(m.chat, {
      text: `🎮 *Akinator - Tebak-tebakan!*\n\n📌 *Perintah:*\n• *${usedPrefix + command} mulai* - Pilih tema dan mulai bermain\n• Pilih jawaban dari daftar yang muncul\n• Gunakan opsi *Kembali* untuk membatalkan jawaban terakhir\n• *${usedPrefix + command} keluar* - Mengakhiri permainan`
    }, { quoted: fkontak })
  }

  if (['keluar', 'end', 'stop'].includes(input)) {
    const aki = sock.akinator[sessionKey]
    if (!aki) {
      return sock.sendMessage(m.chat, { text: '🚫 Kamu tidak sedang bermain Akinator.' }, { quoted: fkontak })
    }
    try {
      await requestAkinator({ action: 'end', sessionId: aki.sessionId })
      delete sock.akinator[sessionKey]
      if (user?.akinator) user.akinator.sesi = false
      return sock.sendMessage(m.chat, { text: '✅ Kamu telah keluar dari sesi Akinator.' }, { quoted: fkontak })
    } catch (error) {
      console.error('[AKINATOR] Gagal mengakhiri sesi:', error.message)
      return sock.sendMessage(m.chat, { text: `⚠️ ${error.message}` }, { quoted: fkontak })
    }
  }

  if (['mulai', 'start'].includes(input) && !args[1]) {
    if (sock.akinator[sessionKey]) {
      return sock.sendMessage(m.chat, { text: '⚠️ Kamu masih dalam sesi Akinator. Jawab dulu pertanyaannya.' }, { quoted: fkontak })
    }
    sock.akinatorPending[sessionKey] = { createdAt: Date.now() }
    try {
      return await sendThemeSelection(sock, m, usedPrefix, command)
    } catch (error) {
      delete sock.akinatorPending[sessionKey]
      console.error('[AKINATOR] Gagal mengirim pilihan tema:', error)
      return sock.sendMessage(m.chat, {
        text: '⚠️ Daftar tema gagal dikirim. Coba lagi sebentar.'
      }, { quoted: fkontak })
    }
  }

  const requestedTheme = input === 'tema' ? args[1]?.toLowerCase() : ['mulai', 'start'].includes(input) ? args[1]?.toLowerCase() : null
  if (requestedTheme) {
    if (sock.akinator[sessionKey]) {
      return sock.sendMessage(m.chat, { text: '⚠️ Kamu masih dalam sesi Akinator. Jawab dulu pertanyaannya atau ketik keluar.' }, { quoted: fkontak })
    }
    const selectedTheme = Object.hasOwn(themes, requestedTheme) ? themes[requestedTheme] : null
    if (!selectedTheme) {
      return sock.sendMessage(m.chat, {
        text: `❌ Tema tidak dikenal. Pilih karakter, benda, atau hewan melalui *${usedPrefix + command} mulai*.`
      }, { quoted: fkontak })
    }
    if (input === 'tema') {
      const pending = sock.akinatorPending[sessionKey]
      if (!pending || Date.now() - pending.createdAt > PENDING_THEME_TTL) {
        delete sock.akinatorPending[sessionKey]
        return sock.sendMessage(m.chat, {
          text: `🔒 Pilihan tema ini bukan untukmu atau sudah kedaluwarsa. Mulai sesi sendiri dengan mengetik *${usedPrefix + command} mulai*, lalu pilih tema dari daftar.`
        }, { quoted: fkontak })
      }
      delete sock.akinatorPending[sessionKey]
    }

    try {
      const data = await requestAkinator({
        action: 'start',
        theme: selectedTheme.id,
        lang: 'id'
      })
      if (!data.sessionId || typeof data.question !== 'string' || !Number.isFinite(Number(data.progression))) {
        throw new Error('Respons API Akinator tidak memiliki sessionId, pertanyaan, atau progres yang valid.')
      }
      const aki = {
        sessionId: data.sessionId,
        themeName: selectedTheme.label,
        question: data.question,
        progression: Number(data.progression),
        answers: [],
        won: Boolean(data.win),
        guess: data.win ? getGuess(data) : null
      }
      sock.akinator[sessionKey] = aki
      if (user?.akinator) user.akinator.sesi = true
      if (aki.won) return await sendGuess(sock, m, aki, usedPrefix, command)
      return await sendQuestion(sock, m, aki, usedPrefix, command)
    } catch (error) {
      console.error('[AKINATOR] Gagal memulai sesi:', error.message)
      return sock.sendMessage(m.chat, {
        text: `⚠️ ${error.message}`
      }, { quoted: fkontak })
    }
  }

  const aki = sock.akinator[sessionKey]
  if (!aki) {
    return sock.sendMessage(m.chat, {
      text: `🔒 Kamu belum punya sesi Akinator. Sesi hanya bisa dimainkan oleh orang yang memulainya. Ketik *${usedPrefix + command} mulai*, lalu pilih tema dari daftar yang muncul.`
    }, { quoted: fkontak })
  }

  const endLocalSession = () => {
    delete sock.akinator[sessionKey]
    if (user?.akinator) user.akinator.sesi = false
  }

  if (input === 'benar' || input === 'salah') {
    if (!aki.won) {
      return sock.sendMessage(m.chat, { text: 'ℹ️ Akinator belum memberikan tebakan.' }, { quoted: fkontak })
    }
    try {
      await requestAkinator({ action: 'end', sessionId: aki.sessionId })
      endLocalSession()
      if (input === 'benar') {
        const caption = `✅ *Tebakan benar!*\n\n📛 *${aki.guess.name}*\n📝 ${aki.guess.description}`
        if (aki.guess.pictureUrl) {
          await sock.sendMessage(m.chat, { image: { url: aki.guess.pictureUrl }, caption }, { quoted: fkontak })
        } else {
          await sock.sendMessage(m.chat, { text: caption }, { quoted: fkontak })
        }
      } else {
        await sock.sendMessage(m.chat, {
          text: '❌ Tebakan salah. Sesi ini diakhiri; kamu bisa mulai permainan baru dengan memilih tema lagi.'
        }, { quoted: fkontak })
      }
      return
    } catch (error) {
      console.error('[AKINATOR] Gagal menutup sesi tebakan:', error.message)
      return sock.sendMessage(m.chat, { text: `⚠️ ${error.message}` }, { quoted: fkontak })
    }
  }

  if (['kembali', 'back'].includes(input)) {
    if (aki.answers.length === 0) {
      return sock.sendMessage(m.chat, { text: 'ℹ️ Kamu sudah berada di pertanyaan pertama.' }, { quoted: fkontak })
    }
    try {
      const data = await requestAkinator({ action: 'back', sessionId: aki.sessionId })
      const won = Boolean(data.win)
      const guess = won ? getGuess(data) : null
      if (!won && (typeof data.question !== 'string' || !Number.isFinite(Number(data.progression)))) {
        throw new Error('Respons API Akinator tidak memiliki pertanyaan atau progres yang valid.')
      }
      aki.answers.pop()
      aki.won = won
      aki.guess = guess
      if (aki.won) return await sendGuess(sock, m, aki, usedPrefix, command)
      aki.question = data.question
      aki.progression = Number(data.progression)
      return await sendQuestion(sock, m, aki, usedPrefix, command)
    } catch (error) {
      console.error('[AKINATOR] Gagal kembali ke pertanyaan sebelumnya:', error.message)
      return sock.sendMessage(m.chat, { text: `⚠️ ${error.message}` }, { quoted: fkontak })
    }
  }

  const answer = Number(input)
  if (!Number.isInteger(answer) || answer < 0 || answer > 4) {
    return sock.sendMessage(m.chat, {
      text: `❌ Pilihan tidak valid. Gunakan daftar jawaban atau ketik angka 0-4.\n\nKetik *${usedPrefix + command} keluar* untuk mengakhiri.`
    }, { quoted: fkontak })
  }

  try {
    const data = await requestAkinator({
      action: 'answer',
      sessionId: aki.sessionId,
      answer
    })
    const won = Boolean(data.win)
    const guess = won ? getGuess(data) : null
    if (!won && (typeof data.question !== 'string' || !Number.isFinite(Number(data.progression)))) {
      throw new Error('Respons API Akinator tidak memiliki pertanyaan atau progres yang valid.')
    }
    aki.answers.push(answer)
    aki.won = won
    aki.guess = guess
    if (won) {
      return await sendGuess(sock, m, aki, usedPrefix, command)
    }
    aki.question = data.question
    aki.progression = Number(data.progression)
    return await sendQuestion(sock, m, aki, usedPrefix, command)
  } catch (error) {
    console.error('[AKINATOR] Gagal memproses jawaban:', error.message)
    return sock.sendMessage(m.chat, {
      text: `⚠️ ${error.message}\nSesi tetap tersimpan; coba lagi atau ketik keluar.`
    }, { quoted: fkontak })
  }
}

handler.help = ['akinator']
handler.tags = ['game']
handler.command = ['akinator', 'aki']
handler.group = true

export default handler
