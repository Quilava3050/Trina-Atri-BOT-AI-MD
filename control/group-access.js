const GROUP_CACHE_TTL = 30_000
const groupMembersCache = new Map()
const groupMembersRequests = new Map()

const normalizeJid = value => {
  const raw = String(value || '').trim().toLowerCase()
  if (!raw) return ''

  const separator = raw.indexOf('@')
  if (separator < 0) {
    const number = raw.replace(/\D/g, '')
    return number ? `${number}@s.whatsapp.net` : ''
  }

  const user = raw.slice(0, separator).split(':')[0]
  const server = raw.slice(separator + 1)
  return user && server ? `${user}@${server}` : ''
}

const getParticipantIds = participant => [
  participant?.id,
  participant?.jid,
  participant?.lid,
  participant?.phoneNumber,
  participant?.full?.id,
  participant?.full?.jid,
  participant?.full?.lid,
  participant?.full?.phoneNumber
].map(normalizeJid).filter(Boolean)

async function getGroupMembers(sock, groupJid) {
  const cached = groupMembersCache.get(groupJid)
  if (cached && cached.expiresAt > Date.now()) return cached.members
  if (groupMembersRequests.has(groupJid)) return groupMembersRequests.get(groupJid)

  const request = (async () => {
    const metadata = await sock.groupMetadata(groupJid)
    if (!Array.isArray(metadata?.participants)) {
      throw new Error('Daftar anggota grup verifikasi tidak tersedia.')
    }

    const members = new Set(metadata.participants.flatMap(getParticipantIds))
    groupMembersCache.set(groupJid, {
      members,
      expiresAt: Date.now() + GROUP_CACHE_TTL
    })
    return members
  })()

  groupMembersRequests.set(groupJid, request)
  try {
    return await request
  } finally {
    groupMembersRequests.delete(groupJid)
  }
}

export async function isGroupMember(sock, groupJid, senderIds) {
  if (!String(groupJid || '').endsWith('@g.us')) {
    throw new Error('Grup verifikasi belum dikonfigurasi dengan benar.')
  }

  const senderJids = new Set((senderIds || []).map(normalizeJid).filter(Boolean))
  if (!senderJids.size) return false

  const members = await getGroupMembers(sock, groupJid)
  return [...senderJids].some(jid => members.has(jid))
}

export function invalidateGroupAccessCache(groupJid) {
  if (groupJid) groupMembersCache.delete(groupJid)
}
