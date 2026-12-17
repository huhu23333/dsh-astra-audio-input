import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, realpath, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const directory = '.dsh/astra-audio'
export const digestOf = bytes => createHash('sha256').update(bytes).digest('hex')
const formats = new Set(['wav', 'mp3', 'm4a', 'webm', 'ogg'])

function leaf(digest, format) {
  if (!/^[a-f0-9]{64}$/.test(digest) || !formats.has(format)) throw new Error('Invalid audio snapshot identity')
  return `${digest}.${format}`
}

// Only local workspaces have a binary publication path. DSH fs owns input
// resolution and all reads. Never use a model-supplied path as a write target.
export async function workspace(ctx, session, signal) {
  const policy = ctx.get('sandboxPolicy')?.resolve({ session })
  if (!policy?.workspaceRoot || !['workspace-write', 'danger-full-access', 'read-only'].includes(policy.mode)) {
    throw new Error('Audio snapshots require a DSH workspace policy')
  }
  const fs = ctx.get('fs')
  const root = await fs.resolve(policy.workspaceRoot, { signal })
  const base = fs.processPath(root)
  if (fs.processPathFromHostPath(base) !== base || await realpath(base) !== base) {
    throw new Error('Audio snapshots require a local workspace')
  }
  const writable = policy.mode !== 'read-only'
  const folder = join(base, directory)
  async function checkFolder(create) {
    for (const path of [join(base, '.dsh'), folder]) {
      if (create) {
        try { await mkdir(path, { mode: 0o700 }) }
        catch (e) { if (e.code !== 'EEXIST') throw e }
      }
      if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) {
        throw new Error('Refusing a redirected audio cache directory')
      }
    }
  }
  async function read(ref, format) {
    const digest = ref.attachmentId.slice('sha256:'.length)
    const path = join(folder, leaf(digest, format))
    await checkFolder(false)
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size !== ref.bytes) throw new Error('Invalid audio snapshot length or type')
    const target = await fs.resolve(path, { signal })
    if (!fs.contains(root, target) || fs.processPath(target) !== path) throw new Error('Invalid audio snapshot path')
    const bytes = Buffer.from(await fs.readBytes(target, signal, ref.bytes))
    if (bytes.length !== ref.bytes || `sha256:${digestOf(bytes)}` !== ref.attachmentId) {
      throw new Error('Audio snapshot checksum mismatch')
    }
    return bytes
  }
  async function save(bytes, format) {
    if (!writable) throw new Error('Cannot save audio snapshots in read-only mode')
    signal?.throwIfAborted()
    const digest = digestOf(bytes)
    const name = leaf(digest, format)
    const path = join(folder, name)
    await checkFolder(true)
    // One ignore rule inside the cache works in any project, including new ones.
    try { await writeFile(join(folder, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 }) }
    catch (e) { if (e.code !== 'EEXIST') throw e }
    const ref = { attachmentId: `sha256:${digest}`, bytes: bytes.length }
    try {
      await read(ref, format)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      const temp = join(folder, `.${randomUUID()}.part`)
      await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
      try {
        signal?.throwIfAborted()
        await checkFolder(false)
        // Hard-link publication is atomic and never replaces a concurrent winner.
        try { await link(temp, path) }
        catch (e) {
          if (e.code === 'EEXIST') await read(ref, format)
          else if (['ENOSYS', 'EOPNOTSUPP', 'EPERM', 'ENOTSUP'].includes(e.code)) {
            await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
          } else throw e
        }
      } finally {
        if (await realpath(folder) === folder) await unlink(temp)
      }
    }
    return `${directory}/${name}`
  }
  return { root, writable, read, save, cwd: ctx.get('workingDirectory')?.get(session) ?? session.header.cwd ?? base }
}

// The log stores a content-addressed DSH attachment, never the mutable source.
// A missing attachment can be recovered using the same checked digest on disk.
export async function requestCache(ctx, options) {
  const session = options.sessionId && ctx.get('sessions')?.get(options.sessionId)
  if (!session || !ctx.get('fs') || !ctx.get('sandboxPolicy')) return undefined
  try { return await workspace(ctx, session, options.signal) }
  catch { options.signal?.throwIfAborted(); return undefined }
}
