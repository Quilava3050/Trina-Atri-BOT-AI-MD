import axios from 'axios'
import { fileTypeFromBuffer } from 'file-type'

const UPLOAD_URL = 'https://put.icu/upload/'

export default async function uploadPutIcu(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Input upload harus berupa Buffer yang tidak kosong.')
  }

  const fileType = await fileTypeFromBuffer(buffer)
  const mimeType = options.mimeType || fileType?.mime || 'application/octet-stream'
  const headers = {
    'Content-Type': mimeType,
    Accept: 'application/json'
  }

  if (options.expirySeconds !== undefined) {
    const expiry = Number(options.expirySeconds)
    if (!Number.isInteger(expiry) || expiry < 60 || expiry > 172800) {
      throw new Error('Masa berlaku upload harus antara 60 dan 172800 detik.')
    }
    headers['Linx-Expiry'] = String(expiry)
  }

  const { data } = await axios.put(UPLOAD_URL, buffer, {
    headers,
    timeout: 120_000,
    maxBodyLength: Infinity
  })

  const rawUrl = typeof data === 'string'
    ? data.trim()
    : data?.direct_url || data?.url
  if (typeof rawUrl !== 'string') {
    throw new Error('put.icu tidak mengembalikan URL file.')
  }

  let uploadedUrl
  try {
    uploadedUrl = new URL(rawUrl)
  } catch {
    throw new Error('put.icu mengembalikan URL yang tidak valid.')
  }

  if (
    uploadedUrl.protocol !== 'https:' ||
    uploadedUrl.hostname !== 'put.icu' ||
    uploadedUrl.pathname === '/'
  ) {
    throw new Error('put.icu mengembalikan URL file yang tidak valid.')
  }

  return uploadedUrl.href
}
