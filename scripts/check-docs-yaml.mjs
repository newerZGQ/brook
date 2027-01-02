#!/usr/bin/env node
// Zero-dependency YAML subset validator for GitHub workflow files.
//
// `scripts/check-docs.mjs` (rule E-WORKFLOW-YAML) uses `collectWorkflowYamlProblems` so that a
// workflow file that a standard YAML parser rejects (for example a plain scalar containing an
// unquoted `: `) fails `pnpm docs:check` in the PR that introduces it.
//
// This is deliberately NOT a full YAML 1.1/1.2 parser. It covers the constructs GitHub workflow
// files use in this repository: comments, block mappings and sequences, flow sequences/mappings,
// single/double quoted scalars (multi-line included), block scalars (`|` / `>`), `${{ ... }}`
// expressions and null values. It reports the syntax errors that “workflow loads as 0 jobs” comes
// from: mapping values in a plain scalar (`: ` / trailing `:`), tabs used for indentation, unclosed
// quotes/flow collections, missing `:` in a block mapping and bad dedents.
//
// Exports:
//   findYamlError(text) -> null | { line, column, message }
//     line is 1-based, column is 1-based (same convention as PyYAML's error position).
//   collectWorkflowYamlProblems(root) -> [{ file, line, column, message }]
//     Parses every `.github/workflows/*.yml|yaml` under `root`; `file` is repo-relative.
import fs from 'node:fs'
import path from 'node:path'

class YamlError extends Error {
  constructor(line, column, message) {
    super(message)
    this.line = line
    this.column = column
  }
}

const err = (line, column, message) => new YamlError(line, column, message)

function preprocess(text) {
  const raw = text.replace(/\r\n?/g, '\n').split('\n')
  return raw.map((line, i) => {
    const lead = /^[ \t]*/.exec(line)[0]
    return { num: i + 1, raw: line, lead, indent: lead.length, text: line.slice(lead.length) }
  })
}

const isBlank = (line) => line.text.trim() === '' || line.text.startsWith('#')

// Drop a trailing `# comment` (a `#` preceded by whitespace) from a single line.
function stripComment(text) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
      return text.slice(0, i)
    }
  }
  return text
}

function isSeqEntry(text) {
  return text === '-' || text.startsWith('- ') || text.startsWith('- #')
}

const isDocMarker = (text) =>
  text === '---' || text === '...' || text.startsWith('--- ') || text.startsWith('... ')

// Index of the `:` that turns a block line into a mapping entry, or -1 when the line is not a
// mapping entry. Quoted and flow keys are skipped as units so `'a: b': c` splits at the right colon.
function findMappingColon(text) {
  if (text.startsWith("'") || text.startsWith('"')) {
    const end = scanQuotedEnd(text, 0)
    if (end < 0) return -1
    let i = end + 1
    while (text[i] === ' ' || text[i] === '\t') i++
    return text[i] === ':' ? i : -1
  }
  if (text.startsWith('[') || text.startsWith('{')) {
    const end = scanFlowEnd(text)
    if (end < 0) return -1
    let i = end + 1
    while (text[i] === ' ' || text[i] === '\t') i++
    return text[i] === ':' ? i : -1
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) return -1
    if (ch === ':' && (i + 1 >= text.length || text[i + 1] === ' ' || text[i + 1] === '\t')) return i
  }
  return -1
}

// Index of the closing quote for a quoted scalar starting at `start`, or -1 if it is not closed on
// this line.
function scanQuotedEnd(text, start) {
  const quote = text[start]
  let i = start + 1
  while (i < text.length) {
    const ch = text[i]
    if (quote === '"' && ch === '\\') {
      i += 2
      continue
    }
    if (quote === "'" && ch === "'" && text[i + 1] === "'") {
      i += 2
      continue
    }
    if (ch === quote) return i
    i++
  }
  return -1
}

// Index of the closing bracket/brace matching text[0], or -1 when the flow collection is not closed
// on this line.
function scanFlowEnd(text) {
  const stack = []
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i++
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '[' || ch === '{') stack.push(ch)
    else if (ch === ']' || ch === '}') {
      if (stack.length === 0) return -1
      stack.pop()
      if (stack.length === 0) return i
    }
  }
  return -1
}

class Parser {
  constructor(text) {
    this.lines = preprocess(text)
    this.pos = 0
  }

  // Next line that is not blank and not a comment, with tab indentation rejected.
  peekContent() {
    while (this.pos < this.lines.length) {
      const line = this.lines[this.pos]
      if (isBlank(line)) {
        this.pos++
        continue
      }
      const tab = line.lead.indexOf('\t')
      if (tab !== -1) {
        throw err(line.num, tab + 1, "found character '\\t' that cannot start any token")
      }
      return line
    }
    return null
  }

  run() {
    try {
      let line = this.peekContent()
      if (line && (line.text === '---' || line.text.startsWith('--- '))) {
        this.pos++
        line = this.peekContent()
      }
      if (line) {
        if (line.indent !== 0) throw err(line.num, line.indent + 1, 'block node must start at column 1')
        this.parseBlock(0)
      }
      line = this.peekContent()
      if (line && (line.text === '...' || line.text.startsWith('... '))) {
        this.pos++
        line = this.peekContent()
      }
      if (line) throw err(line.num, line.indent + 1, 'unexpected content after the document root')
      return null
    } catch (e) {
      if (e instanceof YamlError) return { line: e.line, column: e.column, message: e.message }
      throw e
    }
  }

  parseBlock(indent) {
    const line = this.peekContent()
    if (!line) return
    if (line.indent < indent) return
    if (isSeqEntry(line.text)) return this.parseSequence(indent)
    if (findMappingColon(line.text) >= 0) return this.parseMapping(indent)
    // A scalar as the block value (only reachable for nested values / top-level scalar documents).
    this.pos++
    return this.parseInlineValue(line.text, line, line.indent, indent)
  }

  parseSequence(indent) {
    while (true) {
      const line = this.peekContent()
      if (!line || line.indent < indent) return
      if (line.indent === 0 && isDocMarker(line.text)) return
      if (line.indent > indent) throw err(line.num, line.indent + 1, 'bad indentation of a sequence entry')
      if (!isSeqEntry(line.text)) return
      const m = /^-(?:([ \t]+)(.*))?$/.exec(line.text)
      const spaces = m[1] || ''
      const content = m[2] || ''
      if (content === '' || content.startsWith('#')) {
        this.pos++
        const next = this.peekContent()
        if (next && next.indent > indent) this.parseBlock(next.indent)
        continue
      }
      // Compact item: rewrite the line so its content column becomes the indentation, then parse
      // the node (mapping / nested sequence / scalar) from there.
      const itemIndent = indent + 1 + spaces.length
      line.indent = itemIndent
      line.text = content
      if (isSeqEntry(content)) this.parseSequence(itemIndent)
      else if (findMappingColon(content) >= 0) this.parseMapping(itemIndent)
      else {
        this.pos++
        this.parseInlineValue(content, line, itemIndent, indent)
      }
    }
  }

  parseMapping(indent) {
    while (true) {
      const line = this.peekContent()
      if (!line || line.indent < indent) return
      if (line.indent === 0 && isDocMarker(line.text)) return
      if (line.indent > indent) throw err(line.num, line.indent + 1, 'bad indentation of a mapping entry')
      if (isSeqEntry(line.text)) return
      const colon = findMappingColon(line.text)
      if (colon < 0) throw err(line.num, line.indent + 1, "could not find expected ':'")
      if (colon === 0) throw err(line.num, line.indent + 1, 'empty mapping key')
      const rest = line.text.slice(colon + 1)
      const afterSpaces = /^[ \t]*/.exec(rest)[0]
      const restTrim = rest.slice(afterSpaces.length)
      const valueCol = line.indent + colon + 1 + afterSpaces.length
      this.pos++
      if (restTrim === '' || restTrim.startsWith('#')) {
        this.parseNestedValue(indent)
      } else {
        this.parseInlineValue(restTrim, line, valueCol, indent)
      }
    }
  }

  parseNestedValue(parentIndent) {
    const next = this.peekContent()
    if (!next) return
    if (next.indent > parentIndent) return this.parseBlock(next.indent)
    if (next.indent === parentIndent && isSeqEntry(next.text)) return this.parseSequence(parentIndent)
  }

  parseInlineValue(text, line, colBase, parentIndent) {
    if (text.startsWith('|') || text.startsWith('>')) return this.parseBlockScalar(text, line, colBase, parentIndent)
    if (text.startsWith("'") || text.startsWith('"')) return this.parseQuoted(text, line, colBase)
    if (text.startsWith('[') || text.startsWith('{')) return this.parseFlow(text, line, colBase)
    if (isSeqEntry(text)) throw err(line.num, colBase + 1, 'sequence entries are not allowed here')
    const bare = stripComment(text).trim()
    // An anchor (optionally with a tag) alone on the line attaches to the nested block that follows.
    if (/^&\S+(?:\s+\S+)?$/.test(bare)) return this.parseNestedValue(parentIndent)
    return this.parsePlain(text, line, colBase, parentIndent)
  }

  parseBlockScalar(text, line, colBase, parentIndent) {
    const m = /^[|>](?:[+-]?[1-9]?[+-]?)?/.exec(text)
    const rest = text.slice(m[0].length)
    if (!/^[ \t]*(?:#.*)?$/.test(rest)) {
      throw err(line.num, colBase + m[0].length + 1, 'invalid block scalar header')
    }
    while (this.pos < this.lines.length) {
      const next = this.lines[this.pos]
      if (next.text.trim() === '') {
        this.pos++
        continue
      }
      if (next.indent <= parentIndent) return
      this.pos++
    }
  }

  parseQuoted(text, line, colBase) {
    const quote = text[0]
    let cur = { text, line, colBase, i: 1 }
    while (true) {
      while (cur.i < cur.text.length) {
        const ch = cur.text[cur.i]
        if (quote === '"' && ch === '\\') {
          cur.i += 2
          continue
        }
        if (quote === "'" && ch === "'" && cur.text[cur.i + 1] === "'") {
          cur.i += 2
          continue
        }
        if (ch === quote) {
          cur.i++
          this.checkTrailing(cur.text, cur.i, cur.line, cur.colBase)
          return
        }
        cur.i++
      }
      const next = this.nextContinuation(line)
      cur = { text: next.text, line: next, colBase: next.indent, i: 0 }
    }
  }

  parseFlow(text, line, colBase) {
    const cur = { text, line, colBase, i: 0 }
    const stack = []
    let quote = null
    while (true) {
      if (cur.i >= cur.text.length) {
        const next = this.nextContinuation(line)
        cur.text = next.text
        cur.line = next
        cur.colBase = next.indent
        cur.i = 0
        continue
      }
      const ch = cur.text[cur.i]
      if (quote) {
        if (quote === '"' && ch === '\\') {
          cur.i += 2
          continue
        }
        if (quote === "'" && ch === "'" && cur.text[cur.i + 1] === "'") {
          cur.i += 2
          continue
        }
        if (ch === quote) quote = null
        cur.i++
        continue
      }
      if (ch === "'" || ch === '"') {
        quote = ch
        cur.i++
        continue
      }
      if (ch === '[' || ch === '{') {
        stack.push({ ch, line: cur.line.num, column: cur.colBase + cur.i + 1 })
        cur.i++
        continue
      }
      if (ch === ']' || ch === '}') {
        if (stack.length === 0) throw err(cur.line.num, cur.colBase + cur.i + 1, `unexpected '${ch}'`)
        const open = stack.pop()
        const expected = open.ch === '[' ? ']' : '}'
        if (ch !== expected) {
          throw err(cur.line.num, cur.colBase + cur.i + 1, `expected '${expected}', but got '${ch}'`)
        }
        cur.i++
        if (stack.length === 0) {
          this.checkTrailing(cur.text, cur.i, cur.line, cur.colBase)
          return
        }
        continue
      }
      if (ch === '#' && (cur.i === 0 || cur.text[cur.i - 1] === ' ' || cur.text[cur.i - 1] === '\t')) {
        cur.i = cur.text.length
        continue
      }
      cur.i++
    }
  }

  parsePlain(text, line, colBase, parentIndent) {
    this.checkPlainLine(text, line, colBase)
    // Folded continuation lines of a plain scalar: deeper-indented lines that are not a block start.
    while (true) {
      let j = this.pos
      while (j < this.lines.length && isBlank(this.lines[j])) j++
      if (j >= this.lines.length) return
      const next = this.lines[j]
      if (next.indent <= parentIndent) return
      const tab = next.lead.indexOf('\t')
      if (tab !== -1) throw err(next.num, tab + 1, "found character '\\t' that cannot start any token")
      this.pos = j + 1
      this.checkPlainLine(next.text, next, next.indent)
    }
  }

  checkPlainLine(text, line, colBase) {
    let end = text.length
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
        end = i
        break
      }
    }
    const content = text.slice(0, end)
    for (let i = 0; i < content.length; i++) {
      if (content[i] === ':' && (i + 1 >= content.length || content[i + 1] === ' ' || content[i + 1] === '\t')) {
        throw err(line.num, colBase + i + 1, 'mapping values are not allowed here')
      }
    }
  }

  // Next non-blank line while scanning a multi-line quoted scalar or flow collection. YAML keeps
  // scanning these constructs regardless of the continuation line's indentation, so any line is
  // accepted; EOF means the construct was never closed.
  nextContinuation(origin) {
    while (this.pos < this.lines.length) {
      const line = this.lines[this.pos]
      if (line.text.trim() === '') {
        this.pos++
        continue
      }
      const tab = line.lead.indexOf('\t')
      if (tab !== -1) throw err(line.num, tab + 1, "found character '\\t' that cannot start any token")
      this.pos++
      return line
    }
    throw err(origin.num, origin.indent + 1, 'found unexpected end of stream')
  }

  checkTrailing(text, from, line, colBase) {
    const rest = text.slice(from)
    if (/^[ \t]*$/.test(rest)) return
    if (/^[ \t]+#/.test(rest)) return
    const offset = /^[ \t]*/.exec(rest)[0].length
    const bad = from + offset
    throw err(line.num, colBase + bad + 1, `expected <block end>, but found '${text[bad]}'`)
  }
}

export function findYamlError(text) {
  return new Parser(text).run()
}

export function collectWorkflowYamlProblems(root) {
  const dir = path.join(root, '.github', 'workflows')
  if (!fs.existsSync(dir)) return []
  const problems = []
  const names = fs
    .readdirSync(dir)
    .filter((name) => /\.ya?ml$/i.test(name))
    .sort()
  for (const name of names) {
    const full = path.join(dir, name)
    if (!fs.statSync(full).isFile()) continue
    const failure = findYamlError(fs.readFileSync(full, 'utf8'))
    if (failure) {
      problems.push({ file: `.github/workflows/${name}`, ...failure })
    }
  }
  return problems
}
