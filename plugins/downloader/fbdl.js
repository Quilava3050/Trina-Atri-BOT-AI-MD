import { downloadFacebook } from '../../control/lib/facebook.js'

const isFacebookUrl = value => {
  try {
    const url = new URL(value)
    const hostname = url.hostname.toLowerCase()
    return url.protocol === 'https:' &&
      (hostname === 'facebook.com' ||
        hostname.endsWith('.facebook.com') ||
        hostname === 'fb.watch' ||
        hostname === 'fb.gg')
  } catch {
    return false
  }
}

const handler = async (m, { sock, reply, args, usedPrefix, command }) => {
  const url = args[0]
  if (!url) {
    return reply(
      `Contoh penggunaan:\n${usedPrefix}${command} <link Facebook>\n\n` +
      `Contoh: ${usedPrefix}${command} https://www.facebook.com/share/v/1GPTVpKDiQ/`
    )
  }

  if (!isFacebookUrl(url)) {
    return reply('❌ Masukkan tautan HTTPS yang valid dari Facebook.')
  }

  await reply('⏳ Mengunduh video Facebook...')
  try {
    await downloadFacebook(url, m, sock)
  } catch (error) {
    console.error('[FB Downloader] Gagal mengirim video:', error.message)
    return reply(`❌ Gagal mengunduh video Facebook: ${error.message}`)
  }
}

handler.command = ['fbdl', 'fb', 'facebook']
export default handler
