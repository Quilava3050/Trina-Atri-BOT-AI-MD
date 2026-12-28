import { unoCommand } from "../../control/uno.js"

const handler = async (m, { sock, conn, text }) => {
  const client = sock || conn || global.conn
  try {
    await unoCommand(m, { sock: client, text })
  } catch (err) {
    console.error("[uno]", err)
    await client.sendMessage(m.chat, { text: "Terjadi kesalahan di game Uno." }, { quoted: m })
  }
}

export default Object.assign(handler, {
  help: ["uno create", "uno join", "uno start", "uno leave", "uno stop"],
  tags: ["game", "fun"],
  command: ["uno"]
})
