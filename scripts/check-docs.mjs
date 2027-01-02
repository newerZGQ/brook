#!/usr/bin/env node
// Zero-dependency documentation checker for Brook.
//
// Usage: node scripts/check-docs.mjs [--json] [path...]
// Exit codes: 0 = pass (warnings allowed), 1 = violations, 2 = usage / IO error.
//
// Rule registry (see the technical design, section 5.11.1):
//   E-LINK-MISSING, E-LINK-ABSOLUTE, E-ANCHOR, E-ANCHOR-LEGACY, E-ALT,
//   E-IMG-MISSING, E-IMG-SIZE, E-PARITY-HEADINGS, E-PARITY-CODE, E-PARITY-TABLES,
//   E-PARITY-LINKS, E-PARITY-IMAGES, E-PARITY-SWITCHER, E-MAPPING,
//   E-MAPPING-PREAMBLE, E-SIDEBAR-COVERAGE, E-LOCALE-MIRROR, E-BLACKLIST,
//   E-SOURCE, E-ASSET-SYNC, E-BADGE, E-MERMAID-FENCE, E-FACT-STATES,
//   E-NO-VERSION, E-WORKFLOW-YAML, W-TABLE, W-EXTERNAL, W-RULE-INACTIVE.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { collectWorkflowYamlProblems } from './check-docs-yaml.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const DEFAULT_TARGETS = [
  'README.md',
  'README.zh-CN.md',
  'docs/README-FULL.md',
  'docs/PRINCIPLES.md',
  'docs/PRODUCT-VISION.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'CODE_OF_CONDUCT.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
]

const VERSION_SCAN = ['README.md', 'README.zh-CN.md', 'docs-site/index.md', 'docs-site/zh-CN/index.md']
const FACT_SCAN_ROOTS = ['README.md', 'README.zh-CN.md', 'docs-site']

const BLACKLIST = /(PRD-|TECH-DESIGN-|RESEARCH-|IMPLEMENTATION-|UI-INTERACTION-SPEC-)/
const SITE_URL = 'https://newerzgq.github.io/brook/'
const SITE_TEXT_FILE = /\.(md|json|mts|ts|js|mjs|yml|yaml|txt)$/i
const SITE_EXCLUDED_DIR = /^docs-site\/\.vitepress\/(dist|cache|\.temp)$/

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/')
const exists = (p) => fs.existsSync(p)
const read = (p) => fs.readFileSync(p, 'utf8')
const decode = (s) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

function walk(dir, filter, skipDir) {
  const out = []
  if (!exists(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      if (skipDir && skipDir(full)) continue
      out.push(...walk(full, filter, skipDir))
    } else if (!filter || filter(full)) {
      out.push(full)
    }
  }
  return out.sort()
}

const mdFiles = (dir) => walk(dir, (f) => f.endsWith('.md'))

function scanFences(lines) {
  const inFence = new Array(lines.length).fill(false)
  const fences = []
  let open = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const m = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!open) {
      if (m) {
        open = { lang: (m[2] || '').trim().split(/\s+/)[0] || '', start: i, marker: m[1][0] }
        inFence[i] = true
      }
    } else {
      inFence[i] = true
      if (m && m[1][0] === open.marker && m[2].trim() === '') {
        fences.push({ ...open, end: i })
        open = null
      }
    }
  }
  if (open) fences.push({ ...open, end: lines.length - 1 })
  return { inFence, fences }
}

const stripInlineCode = (line) => line.replace(/``[^`]*``/g, '').replace(/`[^`]*`/g, '')

const LINK_RE = /(!?)\[((?:[^\[\]]|\[[^\]]*\])*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g

function extractLinks(line) {
  const out = []
  LINK_RE.lastIndex = 0
  let m
  while ((m = LINK_RE.exec(line))) {
    const isImg = m[1] === '!'
    const text = m[2]
    const href = m[3]
    if (!isImg) {
      const inner = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(text)
      if (inner) out.push({ kind: 'image', alt: inner[1], href: inner[2] })
    }
    out.push({ kind: isImg ? 'image' : 'link', alt: text, href })
  }
  return out
}

function slugify(text) {
  let s = text.trim().toLowerCase()
  s = s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  s = s.replace(/<[^>]+>/g, '')
  s = s.replace(/[`*_~]/g, '')
  s = s.replace(/[^\p{L}\p{N}\s-]/gu, '')
  s = s.replace(/\s+/g, '-')
  return s
}

function headingSlugs(text) {
  const lines = text.split('\n')
  const { inFence } = scanFences(lines)
  const counts = new Map()
  const set = new Set()
  lines.forEach((line, i) => {
    if (inFence[i]) return
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
    if (!m) return
    const base = slugify(m[1])
    const seen = counts.get(base) || 0
    counts.set(base, seen + 1)
    set.add(seen === 0 ? base : `${base}-${seen}`)
  })
  return set
}

function frontmatterSource(text) {
  const m = /^---\n([\s\S]*?)\n---/.exec(text)
  if (!m) return null
  const line = m[1].split('\n').find((l) => /^source:/.test(l.trim()))
  return line ? line.split(':').slice(1).join(':').trim() : null
}

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------
const problems = []
const warnings = []
const inactive = []
const skipped = []
let linkCount = 0
let externalCount = 0
const externalHosts = new Map()

const problem = (file, line, rule, message) => problems.push({ file, line, rule, message })
const warn = (file, line, rule, message) => warnings.push({ file, line, rule, message })

function inactiveRule(rule, missing) {
  inactive.push(rule)
  warnings.push({ file: '-', line: 0, rule: 'W-RULE-INACTIVE', message: `${rule} (missing input: ${missing})` })
}

// ---------------------------------------------------------------------------
// argument handling
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2)
const json = argv.includes('--json')
const explicit = argv.filter((a) => !a.startsWith('--'))

let targets = []
if (explicit.length > 0) {
  for (const arg of explicit) {
    const full = path.isAbsolute(arg) ? arg : path.join(ROOT, arg)
    if (!exists(full)) {
      console.error(`check-docs: path not found: ${arg}`)
      process.exit(2)
    }
    if (fs.statSync(full).isDirectory()) targets.push(...mdFiles(full))
    else targets.push(full)
  }
} else {
  for (const t of DEFAULT_TARGETS) {
    const full = path.join(ROOT, t)
    if (exists(full)) targets.push(full)
    else skipped.push(t)
  }
  const siteDir = path.join(ROOT, 'docs-site')
  if (exists(siteDir)) {
    targets.push(...mdFiles(siteDir).filter((f) => !f.includes(`${path.sep}.vitepress${path.sep}`)))
  } else {
    skipped.push('docs-site/**')
  }
}
const scanned = [...new Set(targets)].sort()

// ---------------------------------------------------------------------------
// per-file scan
// ---------------------------------------------------------------------------
const imageFiles = new Map() // abs path -> [{file,line}]
const parsed = new Map() // abs path -> { text, lines, inFence, fences, links }

for (const file of scanned) {
  const text = read(file)
  const lines = text.split('\n')
  const { inFence, fences } = scanFences(lines)
  const links = []
  lines.forEach((line, i) => {
    if (inFence[i]) return
    for (const l of extractLinks(stripInlineCode(line))) links.push({ ...l, line: i + 1 })
  })
  parsed.set(file, { text, lines, inFence, fences, links })
  const relFile = rel(file)

  // --- links, images, anchors -------------------------------------------
  for (const link of links) {
    const href = link.href
    if (link.kind === 'image' && !link.alt.trim()) {
      problem(relFile, link.line, 'E-ALT', `image is missing alt text: ${href}`)
    }
    if (/^(https?:|mailto:)/i.test(href)) {
      externalCount += 1
      let host = 'mailto'
      if (!/^mailto:/i.test(href)) {
        try {
          host = new URL(href).host || href
        } catch {
          host = href
        }
      }
      if (!externalHosts.has(host)) externalHosts.set(host, { file: relFile, line: link.line })
      continue
    }
    linkCount += 1
    const [rawPath, fragment] = href.split('#')
    const [targetOnly] = rawPath.split('?')

    if (targetOnly === '') {
      // same-file anchor
      if (fragment) {
        const set = headingSlugs(parsed.get(file).text)
        if (!set.has(fragment.toLowerCase())) {
          problem(relFile, link.line, 'E-ANCHOR', `anchor not found in this file: #${fragment}`)
        }
      }
      continue
    }

    if (targetOnly.startsWith('/')) {
      if (relFile.startsWith('docs-site/')) {
        const asPublic = path.join(ROOT, 'docs-site', 'public', targetOnly)
        if (exists(asPublic)) {
          if (link.kind === 'image') {
            imageFiles.set(asPublic, [...(imageFiles.get(asPublic) || []), { file: relFile, line: link.line }])
          }
          continue
        }
        problem(
          relFile,
          link.line,
          'E-LINK-ABSOLUTE',
          `absolute link is only allowed for existing docs-site/public assets: ${href}`,
        )
      }
      continue
    }

    const resolved = path.normalize(path.join(path.dirname(file), targetOnly))
    if (link.kind === 'image') {
      if (!exists(resolved)) {
        problem(relFile, link.line, 'E-IMG-MISSING', `image file not found: ${targetOnly}`)
        continue
      }
      imageFiles.set(resolved, [...(imageFiles.get(resolved) || []), { file: relFile, line: link.line }])
      continue
    }
    if (!exists(resolved)) {
      problem(relFile, link.line, 'E-LINK-MISSING', `link target not found: ${targetOnly}`)
      continue
    }
    if (fragment && resolved.endsWith('.md')) {
      const set = headingSlugs(read(resolved))
      if (!set.has(fragment.toLowerCase())) {
        problem(relFile, link.line, 'E-ANCHOR', `anchor not found in ${rel(resolved)}: #${fragment}`)
      }
    }
  }

  // --- mermaid fences ----------------------------------------------------
  for (const fence of fences) {
    if (fence.lang !== 'mermaid') continue
    const first = lines.slice(fence.start + 1, fence.end).find((l) => l.trim() !== '')
    if (!first || !/^(graph|flowchart|stateDiagram-v2)\b/.test(first.trim())) {
      problem(relFile, fence.start + 1, 'E-MERMAID-FENCE', `mermaid block must start with graph/flowchart/stateDiagram-v2`)
    }
  }

  // --- table syntax (warnings) ------------------------------------------
  const separatorRe = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/
  for (let i = 1; i < lines.length; i++) {
    if (inFence[i]) continue
    const line = lines[i]
    if (!separatorRe.test(line) || !line.includes('|')) continue
    const header = lines[i - 1] ?? ''
    if (!header.includes('|') || separatorRe.test(header)) continue
    if ((lines[i - 2] ?? '').trim() !== '') {
      warn(relFile, i + 1, 'W-TABLE', 'table header is not preceded by a blank line')
    }
    const cells = line
      .replace(/^\s*\|/, '')
      .replace(/\|\s*$/, '')
      .split('|')
      .map((c) => c.trim())
    for (const cell of cells) {
      if (!/^:?-{3,}:?$/.test(cell)) {
        warn(relFile, i + 1, 'W-TABLE', `separator column has fewer than 3 dashes: "${cell}"`)
        break
      }
    }
  }
}

// ---------------------------------------------------------------------------
// external links are counted, never fetched (W-EXTERNAL, AC-12.3)
// ---------------------------------------------------------------------------
for (const [host, at] of [...externalHosts].sort((a, b) => a[0].localeCompare(b[0]))) {
  warn(at.file, at.line, 'W-EXTERNAL', `external link counted, not checked: ${host}`)
}

// ---------------------------------------------------------------------------
// image sizes (AC-5.3)
// ---------------------------------------------------------------------------
for (const [img, refs] of imageFiles) {
  const size = fs.statSync(img).size
  if (size > 500 * 1024) {
    for (const ref of refs) problem(ref.file, ref.line, 'E-IMG-SIZE', `${rel(img)} is ${size} bytes (> 500 KB)`)
  }
}
const totalImageBytes = [...imageFiles.keys()].reduce((sum, f) => sum + fs.statSync(f).size, 0)
if (totalImageBytes > 3 * 1024 * 1024) {
  problem(rel(scanned[0] || ROOT), 0, 'E-IMG-SIZE', `images total ${totalImageBytes} bytes (> 3 MB)`)
}

// ---------------------------------------------------------------------------
// E-FACT-STATES (AC-10.2)
// ---------------------------------------------------------------------------
const factFiles = []
for (const t of FACT_SCAN_ROOTS) {
  const full = path.join(ROOT, t)
  if (exists(full) && fs.statSync(full).isDirectory()) factFiles.push(...mdFiles(full))
  else if (exists(full)) factFiles.push(full)
}
for (const file of new Set(factFiles)) {
  const lines = read(file).split('\n')
  const { inFence } = scanFences(lines)
  lines.forEach((line, i) => {
    if (inFence[i]) return
    if (/\bfour agent states\b/i.test(line)) {
      problem(rel(file), i + 1, 'E-FACT-STATES', 'says "four agent states"; agentStatusSchema has five states')
    } else if (line.includes('四个状态') && /(agent|智能体|Agent)/.test(line)) {
      problem(rel(file), i + 1, 'E-FACT-STATES', 'says 四个状态; agentStatusSchema has five states')
    }
  })
}

// ---------------------------------------------------------------------------
// E-NO-VERSION (AC-10.3)
// ---------------------------------------------------------------------------
for (const relPath of VERSION_SCAN) {
  const file = path.join(ROOT, relPath)
  if (!exists(file)) {
    skipped.push(relPath)
    continue
  }
  const lines = read(file).split('\n')
  const { inFence } = scanFences(lines)
  lines.forEach((line, i) => {
    if (inFence[i]) return
    if (/img\.shields\.io\/badge\/[^)\s]*version/i.test(line)) {
      problem(relPath, i + 1, 'E-NO-VERSION', 'version badge is not allowed (Q-5 is undecided)')
    } else if (/v0\.\d+/.test(line)) {
      problem(relPath, i + 1, 'E-NO-VERSION', 'documentation version string (v0.x) is not allowed here')
    }
  })
}

// ---------------------------------------------------------------------------
// E-BADGE (AC-1.2 / AC-1.3)
// ---------------------------------------------------------------------------
const pkg = JSON.parse(read(path.join(ROOT, 'package.json')))
const licenseFirstLine = read(path.join(ROOT, 'LICENSE')).split('\n')[0].trim()
const licenseId = licenseFirstLine.split(/\s+/)[0] ?? ''
const engineNode = String(pkg.engines?.node ?? '')
const pnpmVersion = String(pkg.packageManager ?? '').split('@').pop()
const docsBadgeValue = SITE_URL.replace(/^https?:\/\//, '').replace(/\/$/, '')
const BADGE_LABELS = ['node', 'pnpm', 'license', 'docs']
const MAX_BADGES = 5

for (const relPath of ['README.md', 'README.zh-CN.md']) {
  const file = path.join(ROOT, relPath)
  if (!exists(file)) continue
  const lines = read(file).split('\n')
  const { inFence } = scanFences(lines)
  let badgeCount = 0
  lines.forEach((line, i) => {
    if (inFence[i]) return
    for (const m of line.matchAll(/https?:\/\/img\.shields\.io\/[^\s)"']+/g)) {
      const url = m[0]
      badgeCount += 1
      if (/img\.shields\.io\/github\/|\/badge\/dynamic\/|\/endpoint/i.test(url)) {
        problem(relPath, i + 1, 'E-BADGE', `dynamic badge is not allowed: ${url}`)
        continue
      }
      if (/\/badge\/[^/]*version/i.test(url)) {
        problem(relPath, i + 1, 'E-BADGE', `version badge is not allowed: ${url}`)
        continue
      }
      const badge = /\/badge\/([^?#\s]+)/.exec(url)
      if (!badge) continue
      const body = badge[1].replace(/\.(svg|png|json)$/, '')
      const parts = body.split('-')
      const label = parts[0]
      const message = decode(parts.slice(1, -1).join('-') || parts[1] || '')
      if (!BADGE_LABELS.includes(label)) {
        problem(relPath, i + 1, 'E-BADGE', `badge label "${label}" is not allowlisted (${BADGE_LABELS.join(', ')}): ${url}`)
        continue
      }
      if (label === 'node' && message !== engineNode) {
        problem(relPath, i + 1, 'E-BADGE', `node badge says "${message}" but package.json engines.node is "${engineNode}"`)
      } else if (label === 'pnpm' && message !== pnpmVersion) {
        problem(relPath, i + 1, 'E-BADGE', `pnpm badge says "${message}" but package.json packageManager is "${pkg.packageManager}"`)
      } else if (label === 'license' && message.toLowerCase() !== licenseId.toLowerCase()) {
        problem(relPath, i + 1, 'E-BADGE', `license badge says "${message}" but LICENSE starts with "${licenseId}"`)
      } else if (label === 'docs' && message !== docsBadgeValue) {
        problem(relPath, i + 1, 'E-BADGE', `docs badge says "${message}" but the site URL is "${SITE_URL}"`)
      }
    }
  })
  if (badgeCount > MAX_BADGES) {
    problem(relPath, 1, 'E-BADGE', `${badgeCount} badges found; at most ${MAX_BADGES} are allowed`)
  }
}

// ---------------------------------------------------------------------------
// E-BLACKLIST (AC-9.1 / AC-9.3)
// ---------------------------------------------------------------------------
const siteDir = path.join(ROOT, 'docs-site')
if (exists(siteDir)) {
  const siteTextFiles = walk(
    siteDir,
    (f) => SITE_TEXT_FILE.test(f),
    (d) => SITE_EXCLUDED_DIR.test(rel(d)),
  )
  for (const file of siteTextFiles) {
    const text = read(file)
    const lines = text.split('\n')
    lines.forEach((line, i) => {
      const hit = BLACKLIST.exec(line)
      if (hit) {
        problem(rel(file), i + 1, 'E-BLACKLIST', `docs-site must not mention internal design records: ${hit[1]}`)
      }
    })
    const source = frontmatterSource(text)
    if (source && BLACKLIST.test(source)) {
      problem(rel(file), 1, 'E-BLACKLIST', `frontmatter source points at an internal design record: ${source}`)
    }
  }

  // -------------------------------------------------------------------------
  // E-SOURCE (AC-9.3): every site page traces back to a real source
  // -------------------------------------------------------------------------
  const sourceSlugCache = new Map()
  for (const file of mdFiles(siteDir).filter(
    (f) => !f.includes(`${path.sep}.vitepress${path.sep}`) && !f.includes(`${path.sep}public${path.sep}`),
  )) {
    const source = frontmatterSource(read(file))
    if (!source) {
      problem(rel(file), 1, 'E-SOURCE', 'page frontmatter is missing source')
      continue
    }
    if (source === 'new') continue
    const [srcPath, fragment] = source.split('#')
    const target = path.join(ROOT, srcPath)
    if (!exists(target)) {
      problem(rel(file), 1, 'E-SOURCE', `frontmatter source file not found: ${srcPath}`)
      continue
    }
    if (fragment) {
      if (!sourceSlugCache.has(target)) sourceSlugCache.set(target, headingSlugs(read(target)))
      if (!sourceSlugCache.get(target).has(fragment.toLowerCase())) {
        problem(rel(file), 1, 'E-SOURCE', `frontmatter source anchor not found in ${srcPath}: #${fragment}`)
      }
    }
  }
} else {
  skipped.push('docs-site/**')
}

// ---------------------------------------------------------------------------
// README parity (AC-6.3, AC-1.1, AC-6.1)
// ---------------------------------------------------------------------------
function analyzeReadme(relPath) {
  const file = path.join(ROOT, relPath)
  if (!exists(file)) return null
  const text = read(file)
  const lines = text.split('\n')
  const { inFence, fences } = scanFences(lines)
  const headings = []
  const links = []
  let tableSeparators = 0
  lines.forEach((line, i) => {
    if (inFence[i]) return
    const heading = /^(#{2,6}) /.exec(line)
    if (heading) headings.push({ level: heading[1].length, text: line.slice(heading[1].length + 1).trim() })
    if (/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(line) && line.includes('|')) tableSeparators += 1
    for (const l of extractLinks(stripInlineCode(line))) links.push({ ...l, line: i + 1 })
  })
  const firstH2 = lines.findIndex((l) => /^## /.test(l))
  let switcher = null
  for (let i = 0; i < (firstH2 === -1 ? lines.length : firstH2); i++) {
    const line = lines[i]
    if (!line.trim()) continue
    if (!line.includes('English') || !line.includes('简体中文')) continue
    const found = extractLinks(stripInlineCode(line)).filter((l) => l.kind === 'link')
    if (found.length === 1) {
      switcher = { line: i + 1, text: line, href: found[0].href, linkText: found[0].alt }
      break
    }
  }
  return {
    headings,
    codeLangs: fences.map((f) => f.lang),
    tables: tableSeparators,
    links,
    images: links.filter((l) => l.kind === 'image').map((l) => l.href),
    switcher,
  }
}

const en = analyzeReadme('README.md')
const zh = analyzeReadme('README.zh-CN.md')
if (zh) {
  if (en) {
    const levelCounts = (info) => {
      const counts = new Map()
      for (const h of info.headings) counts.set(h.level, (counts.get(h.level) || 0) + 1)
      return counts
    }
    const enLevels = levelCounts(en)
    const zhLevels = levelCounts(zh)
    let levelsMatch = true
    for (let level = 2; level <= 6; level++) {
      const a = enLevels.get(level) || 0
      const b = zhLevels.get(level) || 0
      if (a !== b) {
        levelsMatch = false
        problem(
          'README.zh-CN.md',
          1,
          'E-PARITY-HEADINGS',
          `${'#'.repeat(level)} headings: README.md has ${a}, README.zh-CN.md has ${b}`,
        )
      }
    }
    if (levelsMatch) {
      const enSeq = en.headings.map((h) => h.level).join(',')
      const zhSeq = zh.headings.map((h) => h.level).join(',')
      if (enSeq !== zhSeq) {
        problem('README.zh-CN.md', 1, 'E-PARITY-HEADINGS', `heading level sequence differs: [${enSeq}] vs [${zhSeq}]`)
      }
    }
    if (en.codeLangs.join('|') !== zh.codeLangs.join('|')) {
      problem('README.zh-CN.md', 1, 'E-PARITY-CODE', `code fences: [${en.codeLangs.join(', ')}] vs [${zh.codeLangs.join(', ')}]`)
    }
    if (en.tables !== zh.tables) {
      problem('README.zh-CN.md', 1, 'E-PARITY-TABLES', `tables: README.md has ${en.tables}, README.zh-CN.md has ${zh.tables}`)
    }
    const enLinks = en.links.filter((l) => l.kind === 'link' && l.line !== en.switcher?.line).map((l) => l.href)
    const zhLinks = zh.links.filter((l) => l.kind === 'link' && l.line !== zh.switcher?.line).map((l) => l.href)
    if (enLinks.join('|') !== zhLinks.join('|')) {
      const at = enLinks.findIndex((h, i) => h !== zhLinks[i])
      problem('README.zh-CN.md', 1, 'E-PARITY-LINKS', `link href sequence differs at position ${at + 1}: "${enLinks[at] ?? ''}" vs "${zhLinks[at] ?? ''}"`)
    }
    if (en.images.join('|') !== zh.images.join('|')) {
      problem('README.zh-CN.md', 1, 'E-PARITY-IMAGES', 'image src sequence differs')
    }
  }
  for (const [relPath, info, current, other, otherFile] of [
    ['README.md', en, 'English', '简体中文', './README.zh-CN.md'],
    ['README.zh-CN.md', zh, '简体中文', 'English', './README.md'],
  ]) {
    if (!info) continue
    if (!info.switcher) {
      problem(relPath, 1, 'E-PARITY-SWITCHER', 'language switcher line not found before the first ## heading')
      continue
    }
    const plain = info.switcher.text.replace(/\[[^\]]*\]\([^)]*\)/g, '')
    if (!plain.includes(current)) {
      problem(relPath, info.switcher.line, 'E-PARITY-SWITCHER', `current language "${current}" must be plain text`)
    }
    if (plain.includes(other)) {
      problem(relPath, info.switcher.line, 'E-PARITY-SWITCHER', `other language "${other}" must be a link, not plain text`)
    }
    if (!info.switcher.linkText.includes(other)) {
      problem(relPath, info.switcher.line, 'E-PARITY-SWITCHER', `link text must be the other language "${other}"`)
    }
    if (info.switcher.href !== otherFile) {
      problem(relPath, info.switcher.line, 'E-PARITY-SWITCHER', `switcher link must point at ${otherFile} (got ${info.switcher.href})`)
    }
  }
} else {
  for (const rule of [
    'E-PARITY-HEADINGS',
    'E-PARITY-CODE',
    'E-PARITY-TABLES',
    'E-PARITY-LINKS',
    'E-PARITY-IMAGES',
    'E-PARITY-SWITCHER',
  ]) {
    inactiveRule(rule, 'README.zh-CN.md')
  }
}

// ---------------------------------------------------------------------------
// page map (AC-7.3)
// ---------------------------------------------------------------------------
const pageMapFile = path.join(siteDir, '.vitepress', 'page-map.json')
const legacyFile = path.join(ROOT, 'docs', 'README-FULL.md')
if (exists(pageMapFile)) {
  let map
  try {
    map = JSON.parse(read(pageMapFile))
  } catch (err) {
    console.error(`check-docs: cannot parse ${rel(pageMapFile)}: ${err.message}`)
    process.exit(2)
  }
  const sections = Array.isArray(map.sections) ? map.sections : []
  if (sections.length === 0) {
    problem(rel(pageMapFile), 1, 'E-MAPPING', 'page-map has no sections')
  }
  for (const section of sections) {
    if (!section.title) problem(rel(pageMapFile), 1, 'E-MAPPING', 'section without a title')
    const page = section.page ? path.join(siteDir, section.page) : null
    if (!page || !exists(page)) {
      problem(rel(pageMapFile), 1, 'E-MAPPING', `section "${section.title}" maps to a missing page: ${section.page}`)
    }
  }
  // preamble: contiguous, non-overlapping, covers 1-80
  const preamble = Array.isArray(map.preamble) ? map.preamble : []
  const ranges = preamble.map((p) => {
    const m = /^(\d+)-(\d+)$/.exec(String(p.lines || ''))
    return m ? { from: Number(m[1]), to: Number(m[2]), entry: p } : null
  })
  if (ranges.some((r) => r === null)) {
    problem(rel(pageMapFile), 1, 'E-MAPPING-PREAMBLE', 'preamble entry with malformed lines range')
  }
  const sorted = ranges.filter(Boolean).sort((a, b) => a.from - b.from)
  let expected = 1
  for (const r of sorted) {
    if (r.from !== expected) {
      problem(rel(pageMapFile), 1, 'E-MAPPING-PREAMBLE', `preamble gap or overlap at line ${expected} (next range starts at ${r.from})`)
    }
    expected = r.to + 1
    if (r.entry.action !== 'drop') {
      const target = path.join(siteDir, r.entry.target || '')
      if (!r.entry.target || !exists(target)) {
        problem(rel(pageMapFile), 1, 'E-MAPPING-PREAMBLE', `preamble ${r.entry.id} target page missing: ${r.entry.target}`)
      }
    }
  }
  if (expected !== 81) {
    problem(rel(pageMapFile), 1, 'E-MAPPING-PREAMBLE', `preamble ranges end at line ${expected - 1}, expected 80`)
  }
  // legacy anchors: headings of docs/README-FULL.md must match the 27 source titles
  if (exists(legacyFile)) {
    const legacyHeadings = read(legacyFile)
      .split('\n')
      .filter((l) => /^## /.test(l))
      .map((l) => l.slice(3).trim())
    const mapped = new Set(sections.map((s) => s.title))
    for (const h of legacyHeadings) {
      if (!mapped.has(h)) {
        problem('docs/README-FULL.md', 1, 'E-ANCHOR-LEGACY', `heading is not registered in page-map.json: "${h}"`)
      }
    }
    const legacySet = new Set(legacyHeadings)
    for (const title of mapped) {
      if (!legacySet.has(title)) {
        problem(rel(pageMapFile), 1, 'E-ANCHOR-LEGACY', `page-map section title missing from docs/README-FULL.md: "${title}"`)
      }
    }
  }
} else {
  for (const rule of ['E-MAPPING', 'E-MAPPING-PREAMBLE', 'E-ANCHOR-LEGACY']) {
    inactiveRule(rule, 'docs-site/.vitepress/page-map.json')
  }
}

// ---------------------------------------------------------------------------
// sidebar coverage (AC-7.3)
// ---------------------------------------------------------------------------
const sidebarFile = path.join(siteDir, '.vitepress', 'sidebar.json')
if (exists(sidebarFile) && exists(siteDir)) {
  let sidebar
  try {
    sidebar = JSON.parse(read(sidebarFile))
  } catch (err) {
    console.error(`check-docs: cannot parse ${rel(sidebarFile)}: ${err.message}`)
    process.exit(2)
  }
  const collect = (groups, locale) => {
    const seen = new Map()
    const walkItems = (items) => {
      for (const item of items || []) {
        if (Array.isArray(item.items)) walkItems(item.items)
        else if (item.link) {
          const page = item.link.replace(/^\//, '') + '.md'
          if (seen.has(page)) {
            problem(rel(sidebarFile), 1, 'E-SIDEBAR-COVERAGE', `duplicate sidebar entry for ${page} (${locale})`)
          } else seen.set(page, item)
          const full = path.join(siteDir, page)
          if (!exists(full)) {
            problem(rel(sidebarFile), 1, 'E-SIDEBAR-COVERAGE', `sidebar link points at a missing page: ${item.link} (${locale})`)
          }
        }
      }
    }
    for (const group of groups || []) walkItems(group.items)
    return seen
  }
  const enListed = collect(sidebar.en, 'en')
  const enSitePages = mdFiles(siteDir)
    .map(rel)
    .filter((f) => !f.includes('/.vitepress/') && !f.includes('/public/') && !f.startsWith('docs-site/zh-CN/'))
    .map((f) => f.replace(/^docs-site\//, ''))
    .filter((f) => f !== 'index.md')
  for (const page of enSitePages) {
    if (!enListed.has(page)) {
      problem(rel(sidebarFile), 1, 'E-SIDEBAR-COVERAGE', `content page is not listed in sidebar.en: ${page}`)
    }
  }
  if (exists(path.join(siteDir, 'zh-CN'))) {
    const zhListed = collect(sidebar['zh-CN'], 'zh-CN')
    const zhSitePages = mdFiles(path.join(siteDir, 'zh-CN'))
      .map(rel)
      .map((f) => f.replace(/^docs-site\//, ''))
      .filter((f) => f !== 'zh-CN/index.md')
    for (const page of zhSitePages) {
      if (!zhListed.has(page)) {
        problem(rel(sidebarFile), 1, 'E-SIDEBAR-COVERAGE', `page is not listed in sidebar zh-CN: ${page}`)
      }
    }
  }
} else {
  inactiveRule('E-SIDEBAR-COVERAGE', 'docs-site/.vitepress/sidebar.json')
}

// ---------------------------------------------------------------------------
// locale mirror (AC-7.1)
// ---------------------------------------------------------------------------
if (exists(siteDir) && exists(path.join(siteDir, 'zh-CN'))) {
  const enPages = mdFiles(siteDir)
    .map(rel)
    .filter((f) => !f.includes('/.vitepress/') && !f.includes('/public/') && !f.startsWith('docs-site/zh-CN/'))
    .map((f) => f.replace(/^docs-site\//, ''))
  const zhPages = mdFiles(path.join(siteDir, 'zh-CN'))
    .map(rel)
    .map((f) => f.replace(/^docs-site\/zh-CN\//, ''))
  for (const page of enPages) {
    if (!zhPages.includes(page)) {
      problem('docs-site/zh-CN', 1, 'E-LOCALE-MIRROR', `missing zh-CN mirror page: ${page}`)
    }
  }
  for (const page of zhPages) {
    if (!enPages.includes(page)) {
      problem('docs-site', 1, 'E-LOCALE-MIRROR', `zh-CN page has no English counterpart: ${page}`)
    }
  }
} else {
  inactiveRule('E-LOCALE-MIRROR', 'docs-site/zh-CN/')
}

// ---------------------------------------------------------------------------
// asset sync (section 5.5)
// ---------------------------------------------------------------------------
const overviewImg = path.join(siteDir, 'public', 'screenshots', 'overview.png')
const boardImg = path.join(ROOT, 'docs', 'assets', 'screenshots', 'project-board.png')
if (exists(overviewImg) && exists(boardImg)) {
  const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
  if (hash(overviewImg) !== hash(boardImg)) {
    problem(rel(overviewImg), 1, 'E-ASSET-SYNC', 'overview.png must be byte-identical to docs/assets/screenshots/project-board.png')
  }
} else {
  inactiveRule('E-ASSET-SYNC', 'docs-site/public/screenshots/overview.png')
}

// ---------------------------------------------------------------------------
// E-WORKFLOW-YAML: .github/workflows/*.yml must parse as YAML
// A workflow file a YAML parser rejects never creates any job (the run fails with
// `jobs total = 0`), so syntax errors are caught here instead of on push to main.
// ---------------------------------------------------------------------------
const workflowsDir = path.join(ROOT, '.github', 'workflows')
const workflowFiles = exists(workflowsDir)
  ? fs
      .readdirSync(workflowsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort()
  : []
if (workflowFiles.length === 0) {
  inactiveRule('E-WORKFLOW-YAML', '.github/workflows/*.yml')
} else {
  for (const entry of collectWorkflowYamlProblems(ROOT)) {
    problem(
      entry.file,
      entry.line,
      'E-WORKFLOW-YAML',
      `workflow file is not valid YAML: ${entry.message} (line ${entry.line}, column ${entry.column})`,
    )
  }
}

// ---------------------------------------------------------------------------
// report
// ---------------------------------------------------------------------------
const dedupInactive = [...new Set(inactive)].sort()
const summary = {
  files: scanned.length,
  links: linkCount,
  external: externalCount,
  problems: problems.length,
  warnings: warnings.length,
  skipped: skipped.length,
  inactiveRules: dedupInactive.length,
}

problems.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule))
warnings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule))

if (json) {
  console.log(JSON.stringify({ summary, problems, warnings, skipped }, null, 2))
} else {
  for (const w of warnings) {
    if (w.rule === 'W-RULE-INACTIVE') console.log(`-:0: W-RULE-INACTIVE ${w.message}`)
    else console.log(`${w.file}:${w.line}: ${w.rule} ${w.message}`)
  }
  for (const p of problems) console.log(`${p.file}:${p.line}: ${p.rule} ${p.message}`)
  console.log(
    `checked ${summary.files} files, ${summary.links} links; ${summary.problems} problems; ` +
      `skipped ${summary.skipped}; inactive rules ${summary.inactiveRules}`,
  )
}

process.exit(problems.length > 0 ? 1 : 0)
