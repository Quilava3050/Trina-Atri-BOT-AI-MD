import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const STATE_FILE = path.join(ROOT, "data", "github-bot-sync.json");
const OWNER = "Quilava3050";
const REPO = "Trina-Atri-BOT-AI-MD";
const REPOSITORY_API = `/repos/${OWNER}/${REPO}`;
const MAX_FILE_SIZE = 45 * 1024 * 1024;
const MAX_TOTAL_SIZE = 256 * 1024 * 1024;
const EXCLUDED_DIRECTORIES = new Set([
  ".git",
  ".cache",
  ".npm",
  "auth",
  "auth_info_baileys",
  "data",
  "logs",
  "mediacall",
  "memoriesclassxii",
  "node_modules",
  "session",
  "sessions",
  "temp",
  "tmp"
]);
const EXCLUDED_EXTENSIONS = new Set([
  ".db",
  ".key",
  ".log",
  ".pem",
  ".p12",
  ".pfx",
  ".sqlite"
]);

const shouldSyncPath = filePath => {
  const normalized = filePath.replace(/\\/g, "/");
  const segments = normalized.split("/");
  const fileName = segments[segments.length - 1].toLowerCase();
  const extension = path.posix.extname(fileName);

  if (segments.some(segment => EXCLUDED_DIRECTORIES.has(segment.toLowerCase()))) return false;
  if (fileName.startsWith(".env") || fileName === "settings.js" || fileName === ".npmrc") return false;
  if (/^(credentials?|secrets?)(\.|$)/i.test(fileName)) return false;
  if (EXCLUDED_EXTENSIONS.has(extension)) return false;
  return true;
};

const loadGithubToken = () => {
  if (!process.env.GITHUB_TOKEN && typeof process.loadEnvFile === "function") {
    const envPath = path.join(ROOT, ".env");
    if (fs.existsSync(envPath)) process.loadEnvFile(envPath);
  }

  if (!process.env.GITHUB_TOKEN) {
    const envPath = path.join(ROOT, ".env");
    if (fs.existsSync(envPath)) {
      const contents = fs.readFileSync(envPath, "utf8");
      const match = contents.match(/^\s*(?:export\s+)?GITHUB_TOKEN\s*=\s*(.*?)\s*$/m);
      if (match) {
        let value = match[1].trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        process.env.GITHUB_TOKEN = value;
      }
    }
  }

  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error("GITHUB_TOKEN belum diatur. Tambahkan token GitHub dengan izin Contents: Read and write ke file .env.");
  }
  return token;
};

const createGithubApi = () => {
  const token = loadGithubToken();
  return async (endpoint, { method = "GET", body } = {}) => {
    const response = await fetch(`https://api.github.com${endpoint}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Trina-Atri-BOT-AI-MD",
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const responseText = await response.text();
    let data = null;
    if (responseText) {
      try {
        data = JSON.parse(responseText);
      } catch {
        throw new Error(`GitHub API mengembalikan JSON tidak valid (HTTP ${response.status}).`);
      }
    }
    if (!response.ok) {
      throw new Error(`GitHub API ${response.status}: ${data?.message || response.statusText}`);
    }
    return data;
  };
};

const mapLimit = async (items, limit, callback) => {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await callback(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
};

const collectLocalFiles = async () => {
  const files = new Map();
  let totalSize = 0;

  const walk = async (directory, relativeDirectory = "") => {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      if (!shouldSyncPath(relativePath)) continue;

      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(absolutePath, relativePath);
        continue;
      }
      if (!entry.isFile()) continue;

      const stats = await fs.promises.stat(absolutePath);
      if (stats.size > MAX_FILE_SIZE) {
        throw new Error(`File terlalu besar untuk backup GitHub (maksimal 45 MiB): ${relativePath}`);
      }
      totalSize += stats.size;
      if (totalSize > MAX_TOTAL_SIZE) {
        throw new Error("Total file yang akan disinkronkan melebihi batas 256 MiB.");
      }

      files.set(relativePath, {
        content: await fs.promises.readFile(absolutePath),
        mode: (stats.mode & 0o111) !== 0 ? "100755" : "100644"
      });
    }
  };

  await walk(ROOT);
  return files;
};

const getRepository = async github => {
  return github(REPOSITORY_API);
};

const getRef = async (github, branch) => {
  const encodedBranch = branch.split("/").map(encodeURIComponent).join("/");
  const data = await github(`${REPOSITORY_API}/git/ref/heads/${encodedBranch}`);
  return data.object.sha;
};

const getCommitTree = async (github, commitSha) => {
  const commit = await github(`${REPOSITORY_API}/git/commits/${encodeURIComponent(commitSha)}`);
  const tree = await github(
    `${REPOSITORY_API}/git/trees/${encodeURIComponent(commit.tree.sha)}?recursive=1`
  );
  if (tree.truncated) {
    throw new Error("Daftar file repo GitHub terlalu besar untuk diproses dengan aman.");
  }
  return tree.tree;
};

const getSyncableTreeEntries = tree => tree.filter(entry =>
  entry.type === "blob" && shouldSyncPath(entry.path)
);

const githubBlobSha = content => createHash("sha1")
  .update(`blob ${content.length}\0`)
  .update(content)
  .digest("hex");

const readSyncState = async () => {
  try {
    return JSON.parse(await fs.promises.readFile(STATE_FILE, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`Gagal membaca data sinkronisasi lokal: ${error.message}`);
  }
};

const saveSyncState = async (branch, commitSha) => {
  await fs.promises.mkdir(path.dirname(STATE_FILE), { recursive: true });
  const temporaryPath = `${STATE_FILE}.${process.pid}.tmp`;
  await fs.promises.writeFile(temporaryPath, JSON.stringify({
    owner: OWNER,
    repo: REPO,
    branch,
    commitSha,
    updatedAt: new Date().toISOString()
  }, null, 2));
  await fs.promises.rename(temporaryPath, STATE_FILE);
};

const ensureLocalMatchesBaseline = async (github, state, localFiles) => {
  if (!state?.commitSha) {
    throw new Error("Belum ada backup sinkronisasi. Jalankan .ghbackup terlebih dahulu agar update tidak menimpa perubahan lokal.");
  }
  if (state.owner !== OWNER || state.repo !== REPO) {
    throw new Error("Data sinkronisasi tersimpan untuk repo berbeda. Jalankan .ghbackup untuk menghubungkan repo ini.");
  }

  const baselineTree = getSyncableTreeEntries(
    await getCommitTree(github, state.commitSha)
  );
  const baseline = new Map(baselineTree.map(entry => [entry.path, entry.sha]));
  if (baseline.size !== localFiles.size) {
    throw new Error("File lokal berbeda dari backup terakhir. Jalankan .ghbackup sebelum update agar perubahan tidak hilang.");
  }

  for (const [filePath, file] of localFiles) {
    if (baseline.get(filePath) !== githubBlobSha(file.content)) {
      throw new Error(`Perubahan lokal belum di-backup: ${filePath}. Jalankan .ghbackup sebelum update.`);
    }
  }
};

const downloadRemoteFiles = async (github, treeEntries) => {
  let totalSize = 0;
  const files = new Map();

  await mapLimit(treeEntries, 4, async entry => {
    if (entry.mode !== "100644" && entry.mode !== "100755") {
      throw new Error(`Format file GitHub tidak didukung: ${entry.path}`);
    }
    const data = await github(`${REPOSITORY_API}/git/blobs/${encodeURIComponent(entry.sha)}`);
    if (data.encoding !== "base64") {
      throw new Error(`Encoding file GitHub tidak didukung: ${entry.path}`);
    }
    const content = Buffer.from(data.content.replace(/\s/g, ""), "base64");
    if (content.length > MAX_FILE_SIZE) {
      throw new Error(`File GitHub melebihi batas 45 MiB: ${entry.path}`);
    }
    totalSize += content.length;
    if (totalSize > MAX_TOTAL_SIZE) {
      throw new Error("Total file dari GitHub melebihi batas 256 MiB.");
    }
    files.set(entry.path, { content, mode: entry.mode });
  });
  return files;
};

export const backupBotToGithub = async () => {
  const github = createGithubApi();
  const repository = await getRepository(github);
  const branch = repository.default_branch;
  const parentSha = await getRef(github, branch);
  const remoteTree = await getCommitTree(github, parentSha);
  const remoteFiles = new Map(
    getSyncableTreeEntries(remoteTree).map(entry => [entry.path, entry])
  );
  const localFiles = await collectLocalFiles();
  const updates = [];

  await mapLimit([...localFiles.entries()], 3, async ([filePath, file]) => {
    const previous = remoteFiles.get(filePath);
    const blobSha = githubBlobSha(file.content);
    if (previous?.sha === blobSha && previous.mode === file.mode) return;

    const data = await github(`${REPOSITORY_API}/git/blobs`, {
      method: "POST",
      body: {
        content: file.content.toString("base64"),
        encoding: "base64"
      }
    });
    updates.push({
      path: filePath,
      mode: file.mode,
      type: "blob",
      sha: data.sha
    });
  });

  for (const [filePath, previous] of remoteFiles) {
    if (!localFiles.has(filePath)) {
      updates.push({
        path: filePath,
        mode: previous.mode === "100755" ? "100755" : "100644",
        type: "blob",
        sha: null
      });
    }
  }

  if (!updates.length) {
    await saveSyncState(branch, parentSha);
    return { branch, commitSha: parentSha, changedFiles: 0 };
  }

  const baseCommit = await github(`${REPOSITORY_API}/git/commits/${encodeURIComponent(parentSha)}`);
  const tree = await github(`${REPOSITORY_API}/git/trees`, {
    method: "POST",
    body: {
      base_tree: baseCommit.tree.sha,
      tree: updates
    }
  });
  const commit = await github(`${REPOSITORY_API}/git/commits`, {
    method: "POST",
    body: {
      message: `Backup bot ${new Date().toISOString()}`,
      tree: tree.sha,
      parents: [parentSha]
    }
  });

  const encodedBranch = branch.split("/").map(encodeURIComponent).join("/");
  await github(`${REPOSITORY_API}/git/refs/heads/${encodedBranch}`, {
    method: "PATCH",
    body: {
      sha: commit.sha,
      force: false
    }
  });
  await saveSyncState(branch, commit.sha);
  return { branch, commitSha: commit.sha, changedFiles: updates.length };
};

const ensureSafeDestination = async filePath => {
  const segments = filePath.split("/");
  let current = ROOT;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    if (!current.startsWith(`${ROOT}${path.sep}`)) {
      throw new Error(`Path file GitHub tidak aman: ${filePath}`);
    }
    try {
      const stats = await fs.promises.lstat(current);
      if (stats.isSymbolicLink()) {
        throw new Error(`Path berisi symbolic link, update dibatalkan: ${filePath}`);
      }
      if (index < segments.length - 1 && !stats.isDirectory()) {
        throw new Error(`Path file bentrok dengan file lokal: ${filePath}`);
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
};

const writeFileAtomically = async (filePath, content) => {
  const destination = path.join(ROOT, ...filePath.split("/"));
  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  const temporaryPath = `${destination}.${process.pid}.tmp`;
  try {
    await fs.promises.writeFile(temporaryPath, content);
    await fs.promises.rename(temporaryPath, destination);
  } catch (error) {
    try {
      await fs.promises.unlink(temporaryPath);
    } catch (cleanupError) {
      if (cleanupError.code !== "ENOENT") {
        throw new Error(`${error.message}; gagal membersihkan file sementara: ${cleanupError.message}`);
      }
    }
    throw error;
  }
};

const installDependenciesIfNeeded = async (localFiles, remoteFiles) => {
  const manifestPaths = ["package.json", "package-lock.json"];
  const changed = manifestPaths.some(filePath => {
    const local = localFiles.get(filePath)?.content;
    const remote = remoteFiles.get(filePath)?.content;
    return Boolean(local && remote && !local.equals(remote)) ||
      Boolean(local && !remote) ||
      Boolean(!local && remote);
  });
  if (!changed) return false;

  const command = process.platform === "win32" ? "npm.cmd" : "npm";
  await execFileAsync(command, ["install", "--omit=dev"], {
    cwd: ROOT,
    timeout: 10 * 60 * 1000,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
    ...(process.platform === "win32" ? { shell: true } : {})
  });
  return true;
};

const restoreLocalFiles = async localFiles => {
  const currentFiles = await collectLocalFiles();
  for (const filePath of currentFiles.keys()) {
    if (!localFiles.has(filePath)) {
      await fs.promises.unlink(path.join(ROOT, ...filePath.split("/")));
    }
  }
  for (const [filePath, file] of localFiles) {
    await writeFileAtomically(filePath, file.content);
  }
};

export const updateBotFromGithub = async () => {
  const github = createGithubApi();
  const repository = await getRepository(github);
  const branch = repository.default_branch;
  const state = await readSyncState();
  const localFiles = await collectLocalFiles();
  await ensureLocalMatchesBaseline(github, state, localFiles);

  const commitSha = await getRef(github, branch);
  if (state?.commitSha === commitSha) {
    return { branch, commitSha, changedFiles: 0, dependenciesInstalled: false };
  }

  const remoteTree = await getCommitTree(github, commitSha);
  const treeEntries = getSyncableTreeEntries(remoteTree);
  const remoteFiles = await downloadRemoteFiles(github, treeEntries);
  for (const filePath of remoteFiles.keys()) {
    if (!shouldSyncPath(filePath) || filePath.split("/").some(part => part === "..")) {
      throw new Error(`Path file GitHub tidak aman: ${filePath}`);
    }
    await ensureSafeDestination(filePath);
  }

  const changedPaths = new Set([
    ...localFiles.keys(),
    ...remoteFiles.keys()
  ]);
  let changedFiles = 0;
  for (const filePath of changedPaths) {
    const local = localFiles.get(filePath);
    const remote = remoteFiles.get(filePath);
    if (!local || !remote || !local.content.equals(remote.content) || local.mode !== remote.mode) {
      changedFiles += 1;
    }
  }
  if (!changedFiles) {
    await saveSyncState(branch, commitSha);
    return { branch, commitSha, changedFiles: 0, dependenciesInstalled: false };
  }

  try {
    for (const filePath of localFiles.keys()) {
      if (!remoteFiles.has(filePath)) {
        await fs.promises.unlink(path.join(ROOT, ...filePath.split("/")));
      }
    }
    for (const [filePath, file] of remoteFiles) {
      await writeFileAtomically(filePath, file.content);
    }
    const dependenciesInstalled = await installDependenciesIfNeeded(localFiles, remoteFiles);
    await saveSyncState(branch, commitSha);
    return { branch, commitSha, changedFiles, dependenciesInstalled };
  } catch (error) {
    try {
      await restoreLocalFiles(localFiles);
    } catch (rollbackError) {
      console.error("[GITHUB SYNC] Rollback update gagal:", rollbackError.message);
      throw new Error(`Update gagal (${error.message}) dan pemulihan file juga gagal (${rollbackError.message}).`);
    }
    throw new Error(`Update dibatalkan dan file lokal dipulihkan: ${error.message}`);
  }
};
