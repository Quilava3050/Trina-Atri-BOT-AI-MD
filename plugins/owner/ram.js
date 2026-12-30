import os from 'os'
import fs from 'fs'

const formatSize = (bytes) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(2)} ${units[i]}`
}

const formatUptime = (seconds) => {
  seconds = Math.floor(seconds)
  const d = Math.floor(seconds / 86400)
  const h = Math.floor(seconds % 86400 / 3600)
  const m = Math.floor(seconds % 3600 / 60)
  const s = seconds % 60
  if (d > 0) return `${d} hari, ${h} jam, ${m} menit`
  if (h > 0) return `${h} jam, ${m} menit, ${s} detik`
  return `${m} menit, ${s} detik`
}

let handler = async (m, { sock }) => {
  const cpus = os.cpus()
  const cpuModel = cpus[0]?.model?.trim() || 'Tidak diketahui'
  const cpuSpeedMhz = cpus[0]?.speed || 0
  const cpuCount = cpus.length

  let storageLines = []
  try {
    const stat = await fs.promises.statfs(process.cwd())
    const totalStorage = stat.blocks * stat.bsize
    const freeStorage = stat.bavail * stat.bsize
    const usedStorage = totalStorage - stat.bfree * stat.bsize
    storageLines = [
      `• *Total Storage*: ${formatSize(totalStorage)}`,
      `• *Used Storage*: ${formatSize(usedStorage)}`,
      `• *Free Storage*: ${formatSize(freeStorage)}`
    ]
  } catch {
    storageLines = ['• *Storage*: tidak terbaca']
  }

  let message = `
*Your Bot Specifications*:

${storageLines.join('\n')}
• *Total RAM*: ${formatSize(os.totalmem())}
• *Free RAM*: ${formatSize(os.freemem())}
• *CPU Model*: ${cpuModel}
${cpuSpeedMhz > 0 ? `• *CPU Speed*: ${(cpuSpeedMhz / 1000).toFixed(2)} GHz\n` : ''}• *Number of CPU Cores*: ${cpuCount}
• *Bot Uptime*: ${formatUptime(process.uptime())}
`.trim()

  await sock.sendMessage(m.chat, {
    text: message,
    contextInfo: {
      mentionedJid: [m.sender],
      isForwarded: true,
      forwardingScore: 99,
      forwardedNewsletterMessageInfo: {
        newsletterJid: global.idChannel,
        serverMessageId: null,
        newsletterName: global.namaChannel
      }
    }
  }, { quoted: m })
}

handler.help = ['botspec']
handler.tags = ['info']
handler.command = ['ram', 'botspec', 'botinfo', 'specs']

export default handler
