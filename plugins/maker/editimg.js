import axios from 'axios'
import uploadPutIcu from '../../control/uploadPutIcu.js'
import { createAiStepProgress } from '../../control/ai-step-progress.js'

let handler = async (m, { sock, usedPrefix, command, args, text }) => {
  const apiKey = global.btc
  if (!apiKey) {
    return sock.sendMessage(m.chat, { text: '⚠️ `global.btc` belum di-set di config!' }, { quoted: m })
  }

  const promptText = text || args.join(' ')
  if (!promptText) {
    return sock.sendMessage(m.chat, { 
      text: `🎨 *AI IMAGE EDITING*\n\n📌 *Cara Penggunaan:*\nKirim atau reply gambar dengan caption:\n*${usedPrefix + command} <instruksi edit>*\n\n💡 *Contoh:*\n• *${usedPrefix + command} ubah warna rambut jadi merah*\n• *${usedPrefix + command} tambahkan kacamata hitam*` 
    }, { quoted: m })
  }

  const q = m.quoted ? m.quoted : m
  const mime = (q.msg || q).mimetype || q.mediaType || ''

  if (!/image/g.test(mime) || /webp/g.test(mime)) {
    return sock.sendMessage(m.chat, { 
      text: `⚠️ Harap kirim atau reply gambar (bukan stiker) dengan caption *${usedPrefix + command}*` 
    }, { quoted: m })
  }

  await sock.sendMessage(m.chat, { react: { text: '🍟', key: m.key } })

  let progress = null
  let progressDisabled = false
  const updateProgress = async (method, ...params) => {
    if (!progress || progressDisabled) return
    try {
      await progress[method](...params)
    } catch (error) {
      progressDisabled = true
      console.warn('[EDITIMG] Gagal memperbarui tampilan progress:', error)
    }
  }

  try {
    const startTime = Date.now()
    try {
      progress = await createAiStepProgress(sock, m.chat, m, 'Edit gambar AI', [
        'Mengunduh gambar',
        'Mengunggah gambar',
        'Memulai proses AI',
        'Menunggu hasil edit',
        'Mengirim hasil'
      ])
    } catch (error) {
      progressDisabled = true
      console.warn('[EDITIMG] Gagal memulai tampilan progress:', error)
    }

    const imgBuffer = await q.download?.()
    if (!imgBuffer) throw new Error('Gagal mengunduh gambar dari WhatsApp.')

    await updateProgress('update', 1)
    const imageUrl = await uploadPutIcu(imgBuffer, { mimeType: mime })

    await updateProgress('update', 2)
    const { data: submitData } = await axios.post("https://api.botcahx.eu.org/api/maker/imgedit", {
      text: promptText,
      url: imageUrl,
      apikey: apiKey
    })

    if (!submitData.status || !submitData.jobId) {
      throw new Error(submitData.message || 'Gagal submit job ke server AI.')
    }

    const jobId = submitData.jobId
    const jobType = submitData.type || 'imgedit'

    await updateProgress('update', 3)
    let lastProgressUpdate = 0
    const resultBuffer = await pollJobResult(jobType, jobId, {
      isJsonResult: true,
      onPending: async elapsedMs => {
        if (elapsedMs - lastProgressUpdate < 15000) return
        lastProgressUpdate = elapsedMs
        await updateProgress('update', 3, `Menunggu hasil (${Math.floor(elapsedMs / 1000)} dtk)`)
      },
      onResultDownload: () => updateProgress('update', 4)
    })

    const processTime = Date.now() - startTime

    await updateProgress('update', 4)
    await sock.sendMessage(m.chat, {
      image: resultBuffer,
      caption: `🍟 *Fetching*: ${processTime} ms\n📋 *Prompt*: ${promptText}`
    }, { quoted: m })

    await updateProgress('complete')
    await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } })

  } catch (e) {
    console.error(e)
    await updateProgress('fail')
    await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } })
    
    let errMsg = e.message || e
    if (typeof e === 'string') errMsg = e
    
    await sock.sendMessage(m.chat, {
      text: `❌ *[ ! ] Identifikasi Gagal:*\n${errMsg}`
    }, { quoted: m })
  }
}

handler.help = ['editimg <prompt>']
handler.tags = ['maker']
handler.command = ['editimg']

export default handler

async function pollJobResult(type, jobId, opts = {}) {
  const intervalMs = opts.intervalMs || 3000
  const timeoutMs = opts.timeoutMs || 240000
  const isJsonResult = !!opts.isJsonResult
  const startedAt = Date.now()
  const statusUrl = 'https://api.botcahx.eu.org/api/maker/status/editing-image'

  while (true) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timeout menunggu hasil job (${type}/${jobId}).`)
    }

    const res = await axios.get(statusUrl, {
      params: { type, jobId },
      responseType: 'arraybuffer',
      validateStatus: () => true
    })

    const contentType = (res.headers['content-type'] || '').toLowerCase()
    const isJson = contentType.includes('application/json')

    if (isJson) {
      let data
      try {
        data = JSON.parse(Buffer.from(res.data).toString('utf-8'))
      } catch {
        throw new Error(`Gagal parse response status job (${type}/${jobId}).`)
      }

      if (data.status === 'pending') {
        await opts.onPending?.(Date.now() - startedAt)
        await new Promise(r => setTimeout(r, intervalMs))
        continue
      }

      if (data.status === false) {
        throw new Error(data.message || `Job ${type}/${jobId} gagal diproses.`)
      }

      const resultUrl = data.result || data.url || data.data?.result || data.data?.url

      if (isJsonResult) {
        if (resultUrl) {
          await opts.onResultDownload?.()
          const imgRes = await axios.get(resultUrl, { responseType: 'arraybuffer' })
          return Buffer.from(imgRes.data)
        }
        await new Promise(r => setTimeout(r, intervalMs))
        continue
      }

      await new Promise(r => setTimeout(r, intervalMs))
      continue
    }

    return Buffer.from(res.data)
  }
}