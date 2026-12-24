import similarity from "similarity"

export default async function checkGame(m, sock) {
  if (!global.game) global.game = {}
  if (m.text?.startsWith('.') || m.text?.startsWith('!') || m.text?.startsWith('/')) return

  const game = global.game[m.chat]
  if (!game || game.selesai) return

  const jawabanUser = m.text?.toLowerCase().trim()
  if (!jawabanUser) return

  // Siapa pun di chat boleh ikut menjawab, yang paling cepat benar yang menang.
  if (jawabanUser === game.jawaban.toLowerCase()) {
    game.selesai = true
    clearTimeout(game.timeout)
    delete global.game[m.chat]
    const pemenang = m.sender?.split('@')[0]
    await sock.sendMessage(m.chat, {
      text: `🎉 *Horeee Benar!* @${pemenang} yang menang!\n\nJawabannya adalah *${game.jawaban}* 👏${game.deskripsi ? `\n💡 ${game.deskripsi}` : ""}\n\n🎮 Mau main lagi? *.${game.type}*`,
      mentions: [m.sender],
    }, { quoted: m })
  } else if (similarity(jawabanUser, game.jawaban) >= 0.72) {
    await sock.sendMessage(m.chat, { text: `*🤩 Ayoooo, Hampir benar!*` }, { quoted: m })
  }
  // Jawaban yang jauh tidak direaksi, biar chat grup tidak penuh tanda silang
  // dari obrolan biasa selama kuis berjalan.
}
