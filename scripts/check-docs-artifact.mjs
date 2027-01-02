#!/usr/bin/env node
// Zero-dependency artifact checker for the documentation site.
//
// Usage: node scripts/check-docs-artifact.mjs [dist-dir]   (default docs-site/.vitepress/dist)
// Exit codes: 0 = clean, 1 = violations, 2 = dist directory missing.
//
// Rules:
//   E-ARTIFACT-BLACKLIST  a file name/path under dist matches an internal design record
//   E-SITE-URL            a Markdown source links to a https://newerzgq.github.io/brook/... URL
//                         whose normalised candidate files do not exist in dist
//   W-ARTIFACT-SRC        dist contains source-like entries (*.md)
//   size budget           total dist bytes above 100 MB fails the build
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SITE_URL = 'https://newerzgq.github.io/brook/'
const BLACKLIST = /(PRD-|TECH-DESIGN-|RESEARCH-|IMPLEMENTATION-|UI-INTERACTION-SPEC-)/
const MB = 1024 * 1024

const distArg = process.argv.slice(2).find((a) => !a.startsWith('--'))
const distDir = path.resolve(ROOT, distArg || path.join('docs-site', '.vitepress', 'dist'))

if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
  console.error(`check-docs-artifact: dist directory not found: ${path.relative(ROOT, distDir) || distDir}`)
  process.exit(2)
}

const problems = []
const warnings = []
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/')
const relDist = (p) => path.relative(distDir, p).split(path.sep).join('/')

function walk(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out.sort()
}

// ---------------------------------------------------------------------------
// 1. inventory + blacklist + source-like entries
// ---------------------------------------------------------------------------
const files = walk(distDir)
let totalBytes = 0
const sized = []
for (const file of files) {
  const { size } = fs.statSync(file)
  totalBytes += size
  sized.push({ file: relDist(file), size })
  const hit = BLACKLIST.exec(relDist(file))
  if (hit) {
    problems.push(`-:0: E-ARTIFACT-BLACKLIST ${relDist(file)} (matched "${hit[1]}")`)
  }
  if (/\.md$/i.test(file)) {
    warnings.push(`-:0: W-ARTIFACT-SRC ${relDist(file)}`)
  }
}
sized.sort((a, b) => b.size - a.size)

// ---------------------------------------------------------------------------
// 2. E-SITE-URL: local existence of site deep links found in Markdown sources
// ---------------------------------------------------------------------------
function walkMd(dir) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      out.push(...walkMd(full))
    } else if (entry.name.endsWith('.md')) out.push(full)
  }
  return out.sort()
}

const targetFiles = [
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
  .map((p) => path.join(ROOT, p))
  .filter((p) => fs.existsSync(p))
  .concat(walkMd(path.join(ROOT, 'docs-site')).filter((f) => !f.includes(`${path.sep}.vitepress${path.sep}`)))

const URL_RE = /https:\/\/newerzgq\.github\.io\/brook\/[^\s<>)"'\]]*/g

function candidatesFor(url) {
  let rest = url.slice(SITE_URL.length)
  rest = rest.split('#')[0].split('?')[0]
  const candidates = []
  if (rest === '' || rest.endsWith('/')) {
    candidates.push(`${rest}index.html`)
    const trimmed = rest.replace(/\/+$/, '')
    if (trimmed !== '') candidates.push(`${trimmed}.html`)
  } else if (rest.endsWith('.html')) {
    candidates.push(rest)
  } else {
    candidates.push(`${rest}.html`)
    candidates.push(`${rest}/index.html`)
  }
  return candidates
}

let siteUrlCount = 0
for (const file of [...new Set(targetFiles)]) {
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  let inFence = false
  lines.forEach((line, i) => {
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      return
    }
    if (inFence) return
    for (const match of line.matchAll(URL_RE)) {
      const url = match[0].replace(/[.,;:]+$/, '')
      siteUrlCount += 1
      const candidates = candidatesFor(url)
      const found = candidates.some((c) => fs.existsSync(path.join(distDir, c)))
      if (!found) {
        problems.push(
          `${rel(file)}:${i + 1}: E-SITE-URL ${url} → dist has no ${candidates.map((c) => `dist/${c}`).join(' or ')}`,
        )
      }
    }
  })
}

// ---------------------------------------------------------------------------
// 3. size budget
// ---------------------------------------------------------------------------
if (totalBytes > 100 * MB) {
  problems.push(`-:0: SIZE-BUDGET dist is ${totalBytes} bytes, above the 100 MB budget`)
}

// ---------------------------------------------------------------------------
// report
// ---------------------------------------------------------------------------
for (const w of warnings) console.log(w)
for (const p of problems) console.log(p)
console.log(`dist: ${path.relative(ROOT, distDir) || distDir}`)
console.log(`files: ${files.length}; total: ${totalBytes} bytes (${(totalBytes / MB).toFixed(2)} MB); site URLs checked: ${siteUrlCount}`)
console.log('largest files:')
for (const entry of sized.slice(0, 10)) {
  console.log(`  ${String(entry.size).padStart(9)}  ${entry.file}`)
}
console.log(`problems: ${problems.length}; warnings: ${warnings.length}`)

process.exit(problems.length > 0 ? 1 : 0)
