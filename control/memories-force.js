import fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"

const WHITELIST_PATH = path.resolve(process.cwd(), "data", "whiteclass.json")
const GALLERY_CATEGORIES = ["cewe", "cowo", "together", "video", "bonus", "bromo", "random", "sigma"]

let whitelistWriteQueue = Promise.resolve()
let galleryWriteQueue = Promise.resolve()

const serialize = (queue, operation, setQueue) => {
  const result = queue.then(operation)
  setQueue(result.catch(() => {}))
  return result
}

export const normalizeGalleryJid = value => {
  if (!value) return null
  const jid = String(value).trim().toLowerCase()
  if (!jid) return null

  if (/^\+?[\d\s().-]+$/.test(jid)) {
    const number = jid.replace(/\D/g, "")
    return /^\d{7,15}$/.test(number) ? `${number}@s.whatsapp.net` : null
  }

  const [localPart, server] = jid.split("@")
  if (!localPart || !server) return null
  const local = localPart.split(":")[0]
  if (server === "c.us" || server === "s.whatsapp.net") {
    const number = local.replace(/\D/g, "")
    return /^\d{7,15}$/.test(number) ? `${number}@s.whatsapp.net` : null
  }
  if (server === "lid" && /^\d+$/.test(local)) return `${local}@lid`
  return null
}

export const getGalleryUserAliases = async (sock, values = []) => {
  const aliases = new Set()
  const pending = [...values]

  while (pending.length) {
    const value = pending.pop()
    const jid = normalizeGalleryJid(value)
    if (!jid || aliases.has(jid)) continue
    aliases.add(jid)

    if (jid.endsWith("@lid")) {
      const lidMapping = sock.signalRepository?.lidMapping || sock.lidMapping
      if (typeof lidMapping?.getPNForLID === "function") {
        try {
          const phoneJid = await lidMapping.getPNForLID(jid)
          if (phoneJid) pending.push(phoneJid)
        } catch (error) {
          console.warn("[WHITECLASS] Gagal memetakan LID:", error?.message || error)
        }
      }
    }
  }

  return [...aliases]
}

const readWhitelist = async () => {
  let content
  try {
    content = await fs.readFile(WHITELIST_PATH, "utf8")
  } catch (error) {
    if (error.code === "ENOENT") return []
    throw error
  }

  const entries = JSON.parse(content)
  if (!Array.isArray(entries)) throw new Error("Format data/whiteclass.json harus berupa array.")
  if (entries.some(entry =>
    !entry ||
    typeof entry.id !== "string" ||
    !Array.isArray(entry.aliases) ||
    entry.aliases.some(id => typeof id !== "string")
  )) {
    throw new Error("Isi data/whiteclass.json tidak valid.")
  }
  return entries
}

const hasWhitelistAlias = (entries, aliases) => {
  const wanted = new Set(aliases)
  for (const entry of entries) {
    for (const id of entry.aliases) {
      const normalizedId = normalizeGalleryJid(id)
      if (normalizedId && wanted.has(normalizedId)) return true
    }
  }
  return false
}

const writeWhitelist = async entries => {
  const temporaryPath = path.resolve(process.cwd(), "data", `.whiteclass.${process.pid}.${randomUUID()}.tmp`)
  try {
    await fs.writeFile(temporaryPath, `${JSON.stringify(entries, null, 2)}\n`, "utf8")
    await fs.rename(temporaryPath, WHITELIST_PATH)
  } finally {
    await fs.rm(temporaryPath, { force: true })
  }
}

export const listGalleryWhitelist = () => readWhitelist()

export const addGalleryWhitelist = aliases => serialize(
  whitelistWriteQueue,
  async () => {
    const entries = await readWhitelist()
    const normalized = [...new Set(aliases.map(normalizeGalleryJid).filter(Boolean))]
    if (!normalized.length) throw new Error("Identitas WhatsApp target tidak valid.")

    if (hasWhitelistAlias(entries, normalized)) return false

    const preferredId = normalized.find(id => id.endsWith("@s.whatsapp.net")) || normalized[0]
    entries.push({ id: preferredId, aliases: normalized })
    await writeWhitelist(entries)
    return true
  },
  operation => { whitelistWriteQueue = operation }
)

export const removeGalleryWhitelist = aliases => serialize(
  whitelistWriteQueue,
  async () => {
    const entries = await readWhitelist()
    const normalized = new Set(aliases.map(normalizeGalleryJid).filter(Boolean))
    const index = entries.findIndex(entry =>
      (entry.aliases || [entry.id]).some(id => normalized.has(normalizeGalleryJid(id)))
    )
    if (index < 0) return false

    entries.splice(index, 1)
    await writeWhitelist(entries)
    return true
  },
  operation => { whitelistWriteQueue = operation }
)

export const isGalleryUploader = async aliases => {
  const normalized = new Set(aliases.map(normalizeGalleryJid).filter(Boolean))
  const entries = await readWhitelist()
  return hasWhitelistAlias(entries, [...normalized])
}

const getGithubConfig = () => {
  const token =
    process.env.MEMORIES_GITHUB_TOKEN ||
    process.env.GITHUB_TOKEN ||
    process.env.GIT_ACCESS_TOKEN
  if (!token) {
    throw new Error(
      "Token belum tersedia. Atur MEMORIES_GITHUB_TOKEN, GITHUB_TOKEN, atau GIT_ACCESS_TOKEN pada environment bot."
    )
  }

  return {
    owner: process.env.MEMORIES_GITHUB_OWNER?.trim() || "Quilava3050",
    repo: process.env.MEMORIES_GITHUB_REPO?.trim() || "MemoriesXII",
    branch: process.env.MEMORIES_GITHUB_BRANCH?.trim() || "main",
    token
  }
}

const githubApi = async (token, endpoint, { method = "GET", body } = {}) => {
  const response = await fetch(`https://api.github.com${endpoint}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Trina-Memories-Uploader",
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  })
  const responseText = await response.text()
  let data = null
  if (responseText) {
    try {
      data = JSON.parse(responseText)
    } catch {
      if (response.ok) throw new Error("GitHub API mengembalikan respons JSON yang tidak valid.")
      data = { message: responseText.slice(0, 200) }
    }
  }
  if (!response.ok) {
    const error = new Error(`GitHub API ${response.status}: ${data?.message || response.statusText}`)
    error.status = response.status
    throw error
  }
  return data
}

const readGalleryManifest = async (token, repositoryPath, ref) => {
  try {
    const data = await githubApi(
      token,
      `${repositoryPath}/contents/gallery.json?ref=${encodeURIComponent(ref)}`
    )
    if (Array.isArray(data) || data.type !== "file") {
      throw new Error("gallery.json bukan file JSON yang valid.")
    }
    const entries = JSON.parse(Buffer.from(data.content, "base64").toString("utf8"))
    if (!Array.isArray(entries)) throw new Error("gallery.json harus berisi array.")
    return entries
  } catch (error) {
    if (error.status === 404) return []
    throw error
  }
}

export const publishGalleryMedia = ({ buffer, extension, category, type, caption }) => serialize(
  galleryWriteQueue,
  async () => {
    if (!GALLERY_CATEGORIES.includes(category)) throw new Error("Kategori galeri tidak valid.")
    if (type !== "image" && type !== "video") throw new Error("Jenis media tidak valid.")
    if ((category === "video") !== (type === "video")) {
      throw new Error("Jenis media tidak cocok dengan kategori.")
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error("File media kosong.")

    const { owner, repo, branch, token } = getGithubConfig()
    const repositoryPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
    const branchPath = encodeURIComponent(`heads/${branch}`)
    const refData = await githubApi(token, `${repositoryPath}/git/ref/${branchPath}`)
    const parentSha = refData.object.sha
    const parentCommit = await githubApi(token, `${repositoryPath}/git/commits/${parentSha}`)
    const entries = await readGalleryManifest(token, repositoryPath, parentSha)
    const safeExtension = String(extension).toLowerCase()
    const allowedExtensions = type === "video" ? ["mp4", "webm"] : ["jpg", "png", "webp"]
    if (!allowedExtensions.includes(safeExtension)) {
      throw new Error("Format file media tidak didukung.")
    }

    const mediaPath = `uploads/${category}/${randomUUID()}.${safeExtension}`
    entries.push({
      path: mediaPath,
      category,
      type,
      caption: String(caption || "").trim().slice(0, 120),
      uploadedAt: new Date().toISOString()
    })

    const [mediaBlob, manifestBlob] = await Promise.all([
      githubApi(token, `${repositoryPath}/git/blobs`, {
        method: "POST",
        body: {
          content: buffer.toString("base64"),
          encoding: "base64"
        }
      }),
      githubApi(token, `${repositoryPath}/git/blobs`, {
        method: "POST",
        body: {
          content: `${JSON.stringify(entries, null, 2)}\n`,
          encoding: "utf-8"
        }
      })
    ])
    const tree = await githubApi(token, `${repositoryPath}/git/trees`, {
      method: "POST",
      body: {
        base_tree: parentCommit.tree.sha,
        tree: [
          { path: mediaPath, mode: "100644", type: "blob", sha: mediaBlob.sha },
          { path: "gallery.json", mode: "100644", type: "blob", sha: manifestBlob.sha }
        ]
      }
    })
    const commit = await githubApi(token, `${repositoryPath}/git/commits`, {
      method: "POST",
      body: {
        message: `Add ${category} ${type} to class gallery`,
        tree: tree.sha,
        parents: [parentSha]
      }
    })
    await githubApi(token, `${repositoryPath}/git/refs/${branchPath}`, {
      method: "PATCH",
      body: {
        sha: commit.sha,
        force: false
      }
    })

    return {
      path: mediaPath,
      commitUrl: commit.html_url,
      sha: commit.sha
    }
  },
  operation => { galleryWriteQueue = operation }
)

export const deleteGalleryMedia = mediaPath => serialize(
  galleryWriteQueue,
  async () => {
    const managedPath =
      /^(?:uploads\/(cewe|cowo|together|bonus|bromo|random|sigma)\/[a-f0-9-]{36}\.(jpg|png|webp)|uploads\/(video)\/[a-f0-9-]{36}\.(mp4|webm))$/i
    const match = String(mediaPath || "").match(managedPath)
    if (!match) throw new Error("Path media galeri tidak valid.")

    const { owner, repo, branch, token } = getGithubConfig()
    const repositoryPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
    const branchPath = encodeURIComponent(`heads/${branch}`)
    const refData = await githubApi(token, `${repositoryPath}/git/ref/${branchPath}`)
    const parentSha = refData.object.sha
    const parentCommit = await githubApi(token, `${repositoryPath}/git/commits/${parentSha}`)
    const entries = await readGalleryManifest(token, repositoryPath, parentSha)
    const itemIndex = entries.findIndex(entry => entry?.path === mediaPath)
    if (itemIndex < 0) throw new Error("Media tidak ditemukan di manifest galeri.")

    entries.splice(itemIndex, 1)
    const manifestBlob = await githubApi(token, `${repositoryPath}/git/blobs`, {
      method: "POST",
      body: {
        content: `${JSON.stringify(entries, null, 2)}\n`,
        encoding: "utf-8"
      }
    })
    const tree = await githubApi(token, `${repositoryPath}/git/trees`, {
      method: "POST",
      body: {
        base_tree: parentCommit.tree.sha,
        tree: [
          { path: mediaPath, mode: "100644", type: "blob", sha: null },
          { path: "gallery.json", mode: "100644", type: "blob", sha: manifestBlob.sha }
        ]
      }
    })
    const commit = await githubApi(token, `${repositoryPath}/git/commits`, {
      method: "POST",
      body: {
        message: `Remove ${match[1] || match[2]} media from class gallery`,
        tree: tree.sha,
        parents: [parentSha]
      }
    })
    await githubApi(token, `${repositoryPath}/git/refs/${branchPath}`, {
      method: "PATCH",
      body: {
        sha: commit.sha,
        force: false
      }
    })

    return {
      path: mediaPath,
      commitUrl: commit.html_url,
      sha: commit.sha
    }
  },
  operation => { galleryWriteQueue = operation }
)
