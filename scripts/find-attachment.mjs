#!/usr/bin/env node
/**
 * Resolve a DSH attachment digest to its file path.
 *
 * The placeholder a text-only model receives looks like
 *   [image omitted because this model accepts text only; attachment sha256:1a2b3c4d]
 * where the digest is the first eight hex digits of the attachment's sha256.
 * DSH stores attachments at
 *   <DSH_HOME>/attachments/v1/objects/<first-two>/<full-sha256>
 *
 * Usage:
 *   node scripts/find-attachment.mjs 1a2b3c4d
 *   node scripts/find-attachment.mjs 1a2b3c4d --json
 *
 * The newest matching file wins when several share the prefix.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const objects = path.join(home, 'attachments', 'v1', 'objects')
const prefix = (process.argv[2] ?? '').toLowerCase()
const asJson = process.argv.includes('--json')

if (!/^[0-9a-f]{4,64}$/.test(prefix)) {
  console.error('usage: node scripts/find-attachment.mjs <sha256-prefix> [--json]')
  process.exit(2)
}

const shard = path.join(objects, prefix.slice(0, 2))
if (!fs.existsSync(shard)) {
  console.error(`no attachment shard: ${shard}`)
  process.exit(1)
}

const matches = fs.readdirSync(shard)
  .filter((name) => name.startsWith(prefix))
  .map((name) => {
    const file = path.join(shard, name)
    const stat = fs.statSync(file)
    return { file, size: stat.size, mtimeMs: stat.mtimeMs }
  })
  .sort((a, b) => b.mtimeMs - a.mtimeMs)

if (matches.length === 0) {
  console.error(`no attachment matches prefix ${prefix} in ${shard}`)
  process.exit(1)
}

if (asJson) {
  console.log(JSON.stringify({ prefix, matches }, null, 2))
} else {
  for (const m of matches) console.log(m.file)
}
