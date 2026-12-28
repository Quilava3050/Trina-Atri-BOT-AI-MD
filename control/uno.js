// Uno multiplayer untuk grup WhatsApp.
// Room dibuat di grup, kartu tiap pemain dipilih lewat poll gambar di japri.
// Vote poll didekripsi sendiri karena handler pollUpdateMessage di Baileys
// fork ini masih nonaktif (lihat lib/Utils/process-message.js).
import fs from "fs"
import path from "path"
import crypto from "crypto"
import { decryptPollVote } from "@whiskeysockets/baileys"

const COLORS = ["red", "blue", "green", "yellow"]
const COLOR_DOT = { red: "🔴", blue: "🔵", green: "🟢", yellow: "🟡" }
const COLOR_NAME = { red: "Merah", blue: "Biru", green: "Hijau", yellow: "Kuning" }
const ACTIONS = ["skip", "reverse", "draw2"]
const ACTION_LABEL = { skip: "Skip", reverse: "Reverse", draw2: "+2" }
const MAX_PLAYERS = 6
const HAND_SIZE = 7
const TURN_MS = 60000
const PAGE_SIZE = 10
const ASSET_BASE = "https://raw.githubusercontent.com/jakisoft/uno/main"
const CACHE_DIR = path.join(process.cwd(), "temp", "uno-cards")

// rooms: groupJid -> room
const rooms = new Map()
// pollMsgId -> { room, playerJid, kind: 'play'|'color', options: [{label, hashHex, action}] }
const pendingPolls = new Map()
const hookedSockets = new WeakSet()

const sha256 = buf => crypto.createHash("sha256").update(buf).digest()
const shuffle = arr => {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}
const mention = jid => `@${jid.split("@")[0].split(":")[0]}`
const nameOf = (room, jid) => room.names.get(jid) || mention(jid)
const dmOf = (room, jid) => room.dm?.get(jid) || jid

export const cardLabel = card => {
  if (card.value === "wild") return "⚫ Wild"
  if (card.value === "draw4") return "⚫ Wild +4"
  const v = ACTIONS.includes(card.value) ? ACTION_LABEL[card.value] : card.value
  return `${COLOR_DOT[card.color]} ${v}`
}

const cardAssetPath = card => {
  if (card.value === "wild") return "cards/wild/wild.webp"
  if (card.value === "draw4") return "cards/wild/draw4.webp"
  if (ACTIONS.includes(card.value)) return `cards/action/${card.value}/${card.color}.webp`
  return `cards/numbers/${card.color}/${card.value}.webp`
}

const buildDeck = () => {
  const deck = []
  for (const color of COLORS) {
    deck.push({ color, value: "0" })
    for (let n = 1; n <= 9; n++) {
      deck.push({ color, value: String(n) }, { color, value: String(n) })
    }
    for (const action of ACTIONS) {
      deck.push({ color, value: action }, { color, value: action })
    }
  }
  for (let i = 0; i < 4; i++) {
    deck.push({ color: "wild", value: "wild" }, { color: "wild", value: "draw4" })
  }
  return shuffle(deck)
}

const isPlayable = (card, room) => {
  // tumpukan +2/+4: hanya kartu + yang sama yang bisa menimpa
  if (room.pendingDraw) return card.value === room.pendingDraw.type
  return card.color === "wild" || card.color === room.currentColor || card.value === room.top.value
}

// --- gambar kartu (cache lokal di temp/uno-cards) ---
const imageCache = new Map()
const getCardImage = async assetPath => {
  if (imageCache.has(assetPath)) return imageCache.get(assetPath)
  const file = path.join(CACHE_DIR, assetPath)
  let buf
  if (fs.existsSync(file)) {
    buf = fs.readFileSync(file)
  } else {
    const res = await fetch(`${ASSET_BASE}/${assetPath}`, { signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error(`Gagal ambil gambar kartu ${assetPath}: HTTP ${res.status}`)
    buf = Buffer.from(await res.arrayBuffer())
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, buf)
  }
  imageCache.set(assetPath, buf)
  return buf
}

// --- poll gambar ---
// options: [{ label, assetPath, action }] action bebas (index kartu / 'draw' / 'next' / warna)
const sendImagePoll = async (sock, jid, title, options) => {
  const images = []
  const hashes = []
  for (const opt of options) {
    let buf = await getCardImage(opt.assetPath)
    // gambar kartu webp: ubah ke jpeg, poll gambar WA tidak render webp
    try {
      const sharp = (await import("sharp")).default
      buf = await sharp(buf).jpeg({ quality: 85 }).toBuffer()
    } catch {}
    images.push(buf)
    hashes.push(sha256(buf))
  }
  const messageSecret = crypto.randomBytes(32)
  await sock.sendMessage(jid, { text: "Giliranmu di Uno, pilih kartu di poll berikut:" }).catch(() => {})
  const poll = await sock.sendMessage(jid, {
    poll: {
      name: title,
      values: options.map(o => o.label),
      selectableCount: 1,
      contentType: "IMAGE",
      optionImageHashes: hashes,
      messageSecret
    }
  })
  for (let i = 0; i < options.length; i++) {
    await sock.sendMessage(jid, {
      image: images[i],
      caption: options[i].label,
      association: { type: "MEDIA_POLL", parent: poll }
    })
  }
  // hash vote image poll: sha256( sha256hex(label) + base64(sha256(gambar)) )
  const mapped = options.map((opt, i) => {
    const nameHash = sha256(Buffer.from(opt.label)).toString("hex")
    const optionHash = sha256(Buffer.from(nameHash + hashes[i].toString("base64"))).toString("hex")
    return { ...opt, optionHash }
  })
  return { key: poll.key, messageSecret, options: mapped }
}

const deletePoll = async (sock, jid, key) => {
  if (!key) return
  try {
    await sock.sendMessage(jid, { delete: key })
  } catch {}
}

// --- alur game ---
const drawCards = (room, playerJid, count) => {
  const hand = room.hands.get(playerJid)
  for (let i = 0; i < count; i++) {
    if (!room.deck.length) {
      if (room.discard.length <= 1) break
      const top = room.discard.pop()
      room.deck = shuffle(room.discard)
      room.discard = [top]
    }
    hand.push(room.deck.pop())
  }
}

const countsText = room =>
  room.players.map(j => `${nameOf(room, j)}: ${room.hands.get(j).length}`).join("\n")

const announce = async (sock, room, text, withTopCard = true) => {
  const mentions = room.players
  if (withTopCard && room.top) {
    try {
      let img = await getCardImage(cardAssetPath(room.top))
      try { const sharp = (await import("sharp")).default; img = await sharp(img).jpeg({ quality: 85 }).toBuffer() } catch {}
      await sock.sendMessage(room.groupJid, { image: img, caption: text, mentions })
      return
    } catch {}
  }
  await sock.sendMessage(room.groupJid, { text, mentions })
}

const endRoom = (room, winnerJid) => {
  clearTimeout(room.timer)
  if (room.currentPoll) pendingPolls.delete(room.currentPoll.key.id)
  rooms.delete(room.groupJid)
  return winnerJid
}

const nextIndex = (room, from, steps = 1) => {
  const n = room.players.length
  return (((from + room.direction * steps) % n) + n) % n
}

const startTurn = async (sock, room) => {
  if (!rooms.has(room.groupJid)) return
  const playerJid = room.players[room.turn]
  room.page = 0
  room.drewThisTurn = false
  const note = room.pendingNote ? `${room.pendingNote}\n` : ""
  room.pendingNote = ""
  await announce(
    sock,
    room,
    `${note}Kartu atas: ${cardLabel(room.top)} (warna aktif: ${COLOR_NAME[room.currentColor] || "-"})\n` +
      `Giliran ${mention(playerJid)}\n\nSisa kartu:\n${countsText(room)}`
  )
  await sendHandPoll(sock, room, playerJid)
  clearTimeout(room.timer)
  room.timer = setTimeout(() => {
    handleTimeout(sock, room, playerJid).catch(err => console.error("[uno] timeout:", err))
  }, TURN_MS)
}

const sendHandPoll = async (sock, room, playerJid) => {
  const hand = room.hands.get(playerJid)
  const pageCount = Math.max(1, Math.ceil(hand.length / PAGE_SIZE))
  room.page = ((room.page % pageCount) + pageCount) % pageCount
  const start = room.page * PAGE_SIZE
  const order = hand.map((card, index) => ({ card, index }))
    .sort((a, b) => Number(isPlayable(b.card, room)) - Number(isPlayable(a.card, room)))
  const slice = order.slice(start, start + PAGE_SIZE)

  const seen = new Map()
  const options = slice.map(({ card, index }) => {
    let label = `${isPlayable(card, room) ? "✅ " : ""}${cardLabel(card)}`
    const dup = (seen.get(label) || 0) + 1
    seen.set(label, dup)
    if (dup > 1) label = `${label} (${dup})`
    return { label, assetPath: cardAssetPath(card), action: { type: "play", index } }
  })
  options.push({
    label: room.pendingDraw ? `Ambil ${room.pendingDraw.total} kartu` : room.drewThisTurn ? "Pass" : "Ambil kartu",
    assetPath: "cards/back/back.webp",
    action: { type: "draw" }
  })
  if (pageCount > 1) {
    options.push({
      label: `Kartu lainnya (${room.page + 1}/${pageCount})`,
      assetPath: "cards/back/back.webp",
      action: { type: "next" }
    })
  }

  const title =
    `Giliranmu. Kartu atas: ${cardLabel(room.top)} | warna aktif: ${COLOR_NAME[room.currentColor] || "-"}\n` +
    `✅ = bisa dimainkan. Pilih satu:`
  try {
    const poll = await sendImagePoll(sock, dmOf(room, playerJid), title, options)
    room.currentPoll = poll
    pendingPolls.set(poll.key.id, { room, playerJid, kind: "play", ...poll })
  } catch (err) {
    console.error("[uno] gagal kirim poll tangan:", err)
    await sock.sendMessage(room.groupJid, {
      text: `Gagal kirim pilihan kartu ke japri ${mention(playerJid)}. Pastikan nomor bot tersimpan / pernah chat bot dulu. Giliran dilewati.`,
      mentions: [playerJid]
    })
    await advanceTurn(sock, room, 1)
  }
}

const sendColorPoll = async (sock, room, playerJid, card) => {
  const options = COLORS.map(color => ({
    label: `${COLOR_DOT[color]} ${COLOR_NAME[color]}`,
    assetPath: `cards/wild/colored/${card.value}-${color}.webp`,
    action: { type: "color", color }
  }))
  const poll = await sendImagePoll(sock, dmOf(room, playerJid), "Pilih warna berikutnya:", options)
  room.currentPoll = poll
  pendingPolls.set(poll.key.id, { room, playerJid, kind: "color", card, ...poll })
  clearTimeout(room.timer)
  room.timer = setTimeout(() => {
    // tidak pilih warna: acak
    const color = COLORS[Math.floor(Math.random() * COLORS.length)]
    resolveWild(sock, room, playerJid, card, color).catch(err => console.error("[uno] wild timeout:", err))
  }, TURN_MS)
}

const advanceTurn = async (sock, room, steps) => {
  room.turn = nextIndex(room, room.turn, steps)
  await startTurn(sock, room)
}

const checkWin = async (sock, room, playerJid) => {
  if (room.hands.get(playerJid).length > 0) return false
  await announce(sock, room, `${mention(playerJid)} menang. Kartunya habis.\n\nSisa kartu:\n${countsText(room)}`)
  endRoom(room, playerJid)
  return true
}

const applyCard = async (sock, room, playerJid, card) => {
  room.top = card
  room.discard.push(card)
  if (card.color !== "wild") room.currentColor = card.color

  const remaining = room.hands.get(playerJid).length
  let note = `${mention(playerJid)} memainkan ${cardLabel(card)}.`
  if (remaining === 1) note += `\nUNO. ${mention(playerJid)} sisa 1 kartu.`
  room.pendingNote = note
  if (await checkWin(sock, room, playerJid)) return

  if (card.value === "wild" || card.value === "draw4") {
    await announce(sock, room, `${note}\n${mention(playerJid)} memilih warna...`)
    room.pendingNote = ""
    await sendColorPoll(sock, room, playerJid, card)
    return
  }
  if (card.value === "skip") return advanceTurn(sock, room, 2)
  if (card.value === "reverse") {
    room.direction *= -1
    // 2 pemain: reverse = skip
    return advanceTurn(sock, room, room.players.length === 2 ? 2 : 1)
  }
  if (card.value === "draw2") {
    room.pendingDraw = { type: "draw2", total: (room.pendingDraw?.total || 0) + 2 }
    room.pendingNote += `\nTumpukan +${room.pendingDraw.total}. Pemain berikutnya bisa menimpa dengan +2 atau ambil ${room.pendingDraw.total} kartu.`
    return advanceTurn(sock, room, 1)
  }
  return advanceTurn(sock, room, 1)
}

const resolveWild = async (sock, room, playerJid, card, color) => {
  if (!rooms.has(room.groupJid)) return
  clearTimeout(room.timer)
  room.currentColor = color
  room.pendingNote = `Warna aktif sekarang: ${COLOR_DOT[color]} ${COLOR_NAME[color]}.`
  if (card.value === "draw4") {
    room.pendingDraw = { type: "draw4", total: (room.pendingDraw?.total || 0) + 4 }
    room.pendingNote += `\nTumpukan +${room.pendingDraw.total}. Pemain berikutnya bisa menimpa dengan Wild +4 atau ambil ${room.pendingDraw.total} kartu.`
    return advanceTurn(sock, room, 1)
  }
  return advanceTurn(sock, room, 1)
}

const handleDraw = async (sock, room, playerJid) => {
  drawCards(room, playerJid, 1)
  const hand = room.hands.get(playerJid)
  const drawn = hand[hand.length - 1]
  await announce(sock, room, `${mention(playerJid)} ambil 1 kartu.`, false)
  if (drawn && isPlayable(drawn, room)) {
    // tawarkan mainkan kartu yang baru diambil lewat poll baru
    room.drewThisTurn = true
    await sendHandPoll(sock, room, playerJid)
    clearTimeout(room.timer)
    room.timer = setTimeout(() => {
      handleTimeout(sock, room, playerJid, true).catch(err => console.error("[uno] timeout:", err))
    }, TURN_MS)
    return
  }
  return advanceTurn(sock, room, 1)
}

const handleTimeout = async (sock, room, playerJid, alreadyDrew = false) => {
  if (!rooms.has(room.groupJid)) return
  if (room.players[room.turn] !== playerJid) return
  if (room.currentPoll) {
    pendingPolls.delete(room.currentPoll.key.id)
    await deletePoll(sock, dmOf(room, playerJid), room.currentPoll.key)
    room.currentPoll = null
  }
  room.drewThisTurn = false
  if (!alreadyDrew) {
    drawCards(room, playerJid, 1)
    await announce(sock, room, `${mention(playerJid)} kehabisan waktu, ambil 1 kartu. Giliran lewat.`, false)
  } else {
    await announce(sock, room, `${mention(playerJid)} kehabisan waktu. Giliran lewat.`, false)
  }
  return advanceTurn(sock, room, 1)
}

const handleChoice = async (sock, pending, action) => {
  const { room, playerJid } = pending
  if (!rooms.has(room.groupJid)) return
  pendingPolls.delete(pending.key.id)
  await deletePoll(sock, dmOf(room, playerJid), pending.key)
  if (room.currentPoll?.key.id === pending.key.id) room.currentPoll = null

  if (pending.kind === "color") {
    if (action.type === "color") return resolveWild(sock, room, playerJid, pending.card, action.color)
    return
  }
  if (room.players[room.turn] !== playerJid) return
  clearTimeout(room.timer)

  if (action.type === "next") {
    room.page += 1
    await sendHandPoll(sock, room, playerJid)
    room.timer = setTimeout(() => {
      handleTimeout(sock, room, playerJid, room.drewThisTurn).catch(err => console.error("[uno] timeout:", err))
    }, TURN_MS)
    return
  }
  if (action.type === "draw") {
    if (room.pendingDraw) {
      const total = room.pendingDraw.total
      room.pendingDraw = null
      drawCards(room, playerJid, total)
      room.pendingNote = `${mention(playerJid)} ambil ${total} kartu dari tumpukan dan kehilangan giliran.`
      return advanceTurn(sock, room, 1)
    }
    if (room.drewThisTurn) {
      room.drewThisTurn = false
      await announce(sock, room, `${mention(playerJid)} pass.`, false)
      return advanceTurn(sock, room, 1)
    }
    return handleDraw(sock, room, playerJid)
  }
  if (action.type === "play") {
    const hand = room.hands.get(playerJid)
    const card = hand[action.index]
    if (!card) return sendHandPoll(sock, room, playerJid)
    if (!isPlayable(card, room)) {
      await sock.sendMessage(playerJid, {
        text: `${cardLabel(card)} tidak bisa dimainkan. Kartu atas ${cardLabel(room.top)}, warna aktif ${COLOR_NAME[room.currentColor] || "-"}. Pilih lagi:`
      })
      await sendHandPoll(sock, room, playerJid)
      room.timer = setTimeout(() => {
        handleTimeout(sock, room, playerJid, room.drewThisTurn).catch(err => console.error("[uno] timeout:", err))
      }, TURN_MS)
      return
    }
    hand.splice(action.index, 1)
    room.drewThisTurn = false
    return applyCard(sock, room, playerJid, card)
  }
}

// --- vote poll masuk ---
const normalizeJid = jid => (jid ? jid.replace(/:\d+@/, "@") : jid)

const onPollVote = async (sock, msg) => {
  const content = msg.message?.pollUpdateMessage
  if (!content) return
  const creationKey = content.pollCreationMessageKey
  const pending = creationKey?.id && pendingPolls.get(creationKey.id)
  if (!pending) return
  const voterJid = msg.key.participant || msg.key.remoteJid
  console.log("[uno] vote masuk", creationKey.id, "voter", voterJid, "player", pending.playerJid)
  const creatorCandidates = [sock.user?.id, sock.user?.lid].filter(Boolean)
  const voterCandidates = [...new Set([voterJid, normalizeJid(voterJid), msg.key.participantPn, msg.key.remoteJid, pending.playerJid, dmOf(pending.room, pending.playerJid)].filter(Boolean))]
  let vote = null
  for (const pollCreatorJid of creatorCandidates) {
    for (const v of voterCandidates) {
      try {
        vote = decryptPollVote(content.vote, {
          pollEncKey: pending.messageSecret,
          pollCreatorJid: normalizeJid(pollCreatorJid),
          pollMsgId: creationKey.id,
          voterJid: normalizeJid(v)
        })
        if (vote?.selectedOptions?.length) break
      } catch {}
    }
    if (vote?.selectedOptions?.length) break
  }
  if (!vote?.selectedOptions?.length) { console.log("[uno] vote gagal didekripsi"); return }

  const chosen = vote.selectedOptions.map(o => Buffer.from(o).toString("hex"))
  const option = pending.options.find(o => chosen.includes(o.optionHash) || chosen.includes(sha256(Buffer.from(o.label)).toString("hex")))
  if (!option) { console.log("[uno] opsi vote tidak cocok", chosen, pending.options.map(o=>[o.label,o.optionHash])); return }
  await handleChoice(sock, pending, option.action)
}

export const hookUnoVotes = sock => {
  if (!sock?.ev || hookedSockets.has(sock)) return
  hookedSockets.add(sock)
  sock.ev.on("messages.upsert", async ({ messages }) => {
    for (const msg of messages || []) {
      try {
        await onPollVote(sock, msg)
      } catch (err) {
        console.error("[uno] poll vote:", err)
      }
    }
  })
}

// --- perintah ---
export const unoCommand = async (m, { sock, text }) => {
  hookUnoVotes(sock)
  const groupJid = m.chat
  const sender = m.sender
  const sub = (text || "").trim().toLowerCase().split(/\s+/)[0] || ""
  const reply = txt => sock.sendMessage(groupJid, { text: txt, mentions: [sender] }, { quoted: m })

  if (!groupJid.endsWith("@g.us")) {
    return sock.sendMessage(groupJid, { text: "Uno hanya bisa dimainkan di grup. Kartu pilihanmu nanti dikirim ke japri." }, { quoted: m })
  }

  let room = rooms.get(groupJid)

  if (!sub || sub === "help") {
    return reply(
      "Game Uno (2-6 pemain, kartu dipilih lewat poll gambar di japri):\n\n" +
        ".uno create - buat room\n" +
        ".uno join - ikut main\n" +
        ".uno start - mulai (host, minimal 2 pemain)\n" +
        ".uno leave - keluar\n" +
        ".uno stop - bubarkan room (host)"
    )
  }

  if (sub === "create") {
    if (room) return reply("Sudah ada room Uno di grup ini. Ketik .uno join untuk ikut, atau .uno stop untuk membubarkan.")
    room = {
      groupJid,
      host: sender,
      players: [sender],
      names: new Map([[sender, m.pushName || mention(sender)]]),
      dm: new Map([[sender, m.senderPn || m.participantPn || sender]]),
      hands: new Map(),
      deck: [],
      discard: [],
      top: null,
      currentColor: null,
      turn: 0,
      direction: 1,
      page: 0,
      timer: null,
      currentPoll: null,
      drewThisTurn: false,
      started: false
    }
    rooms.set(groupJid, room)
    return reply(
      `Room Uno dibuat oleh ${mention(sender)}.\nPemain: 1/${MAX_PLAYERS}\n\n` +
        `Ketik .uno join untuk ikut.\nHost ketik .uno start untuk mulai (minimal 2 pemain).`
    )
  }

  if (!room) return reply("Belum ada room Uno. Ketik .uno create dulu.")

  if (sub === "join") {
    if (room.started) return reply("Game sudah mulai, tidak bisa join di tengah.")
    if (room.players.includes(sender)) return reply("Kamu sudah ada di room.")
    if (room.players.length >= MAX_PLAYERS) return reply(`Room penuh (${MAX_PLAYERS} pemain).`)
    room.players.push(sender)
    room.names.set(sender, m.pushName || mention(sender))
    room.dm.set(sender, m.senderPn || m.participantPn || sender)
    return sock.sendMessage(
      groupJid,
      {
        text: `${mention(sender)} ikut main. Pemain: ${room.players.length}/${MAX_PLAYERS}\n${room.players.map(j => nameOf(room, j)).join(", ")}`,
        mentions: room.players
      },
      { quoted: m }
    )
  }

  if (sub === "start") {
    if (room.started) return reply("Game sudah berjalan.")
    if (sender !== room.host) return reply("Hanya host yang bisa memulai game.")
    if (room.players.length < 2) return reply("Minimal 2 pemain untuk mulai.")
    room.started = true
    room.deck = buildDeck()
    for (const jid of room.players) {
      room.hands.set(jid, room.deck.splice(0, HAND_SIZE))
    }
    // kartu pertama: bukan wild
    let first = room.deck.pop()
    while (first.color === "wild") {
      room.deck.unshift(first)
      first = room.deck.pop()
    }
    room.top = first
    room.discard = [first]
    room.currentColor = first.color
    room.turn = 0
    room.direction = 1
    await reply(`Game Uno dimulai. Poll kartu dikirim ke japri ${mention(room.players[0])}.`)
    await announce(
      sock,
      room,
      `Game Uno dimulai. ${room.players.length} pemain, masing-masing ${HAND_SIZE} kartu.\n` +
        `Pilihan kartu dikirim ke japri tiap pemain.\nKartu pertama: ${cardLabel(first)}`
    )
    // efek kartu pertama disederhanakan: tidak diterapkan, pemain pertama langsung jalan
    return startTurn(sock, room)
  }

  if (sub === "leave") {
    const idx = room.players.indexOf(sender)
    if (idx === -1) return reply("Kamu tidak ada di room ini.")
    const wasTurn = room.started && room.players[room.turn] === sender
    if (wasTurn) {
      clearTimeout(room.timer)
      if (room.currentPoll) {
        pendingPolls.delete(room.currentPoll.key.id)
        await deletePoll(sock, dmOf(room, sender), room.currentPoll.key)
        room.currentPoll = null
      }
    }
    if (room.hands.has(sender)) room.discard.push(...room.hands.get(sender))
    room.hands.delete(sender)
    room.players.splice(idx, 1)
    room.names.delete(sender)
    if (!room.players.length) {
      endRoom(room)
      return reply("Semua pemain keluar. Room dibubarkan.")
    }
    if (sender === room.host) room.host = room.players[0]
    await sock.sendMessage(
      groupJid,
      { text: `${mention(sender)} keluar dari game. Sisa pemain: ${room.players.length}.`, mentions: [sender, ...room.players] },
      { quoted: m }
    )
    if (room.started && room.players.length === 1) {
      const winner = room.players[0]
      await announce(sock, room, `${mention(winner)} menang karena pemain lain keluar.`, false)
      endRoom(room, winner)
      return
    }
    if (room.started) {
      if (idx < room.turn) room.turn -= 1
      if (room.turn >= room.players.length) room.turn = 0
      if (wasTurn) return startTurn(sock, room)
    }
    return
  }

  if (sub === "stop") {
    if (sender !== room.host) return reply("Hanya host yang bisa membubarkan room.")
    if (room.currentPoll) {
      const cur = room.players[room.turn]
      if (cur) await deletePoll(sock, dmOf(room, cur), room.currentPoll.key)
    }
    endRoom(room)
    return reply("Room Uno dibubarkan.")
  }

  return reply(
    "Perintah Uno:\n" +
      ".uno create - buat room\n" +
      ".uno join - ikut main\n" +
      ".uno start - mulai (host, minimal 2 pemain)\n" +
      ".uno leave - keluar\n" +
      ".uno stop - bubarkan room (host)"
  )
}
