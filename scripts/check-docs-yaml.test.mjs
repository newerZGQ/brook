#!/usr/bin/env node
// Tests for the zero-dependency workflow YAML validator used by `pnpm docs:check`
// (rule E-WORKFLOW-YAML). Run with: pnpm docs:test
//
// Regression context: `.github/workflows/docs.yml` on main had an unquoted `: ` inside a plain
// scalar on line 49. GitHub Actions could not load the workflow (run failure, 0 jobs), Pages was
// never deployed and https://newerzgq.github.io/brook/ returned 404. These tests pin:
//   - the broken line is still reported at line 49 / column 54 with the PyYAML message;
//   - the fixed line and every current workflow file pass;
//   - `pnpm docs:check` itself fails on the broken file and passes on the fixed one;
//   - the Docs check workflow triggers on `.github/workflows/*.yml` changes.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { collectWorkflowYamlProblems, findYamlError } from './check-docs-yaml.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORKFLOWS = path.join(ROOT, '.github', 'workflows')
const DOCS_YML = path.join(WORKFLOWS, 'docs.yml')

const FIXED_LINE = "      - name: 'Show Node version (package.json engines: >=24.22.3)'"
const BROKEN_LINE = '      - name: Show Node version (package.json engines: >=24.22.3)'

function docsYmlText() {
  return fs.readFileSync(DOCS_YML, 'utf8')
}

// Reconstruct the exact file from main (commit 301a8f9): only line 49 differs.
function brokenDocsYmlText() {
  const text = docsYmlText()
  assert.ok(text.includes(`${FIXED_LINE}\n`), 'docs.yml should contain the quoted step name')
  return text.replace(`${FIXED_LINE}\n`, `${BROKEN_LINE}\n`)
}

function makeFixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brook-check-docs-'))
  for (const rel of ['scripts/check-docs.mjs', 'scripts/check-docs-yaml.mjs', 'package.json', 'LICENSE']) {
    const target = path.join(dir, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(path.join(ROOT, rel), target)
  }
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  return dir
}

function runChecker(dir) {
  const result = spawnSync(process.execPath, [path.join(dir, 'scripts', 'check-docs.mjs'), '--json'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(result.error, undefined, `check-docs failed to spawn: ${result.error}`)
  let report = null
  try {
    report = JSON.parse(result.stdout)
  } catch {
    assert.fail(`check-docs --json did not print JSON (status ${result.status}):\n${result.stdout}\n${result.stderr}`)
  }
  return { status: result.status, report }
}

function withFixture(files, fn) {
  const dir = makeFixture(files)
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// --- AC-1: docs.yml is valid YAML and keeps its jobs / triggers -----------------------------

test('docs.yml parses and every workflow file in the repository parses', () => {
  assert.equal(findYamlError(docsYmlText()), null)
  const problems = collectWorkflowYamlProblems(ROOT)
  assert.deepEqual(problems, [])
  const names = fs.readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/i.test(f)).sort()
  assert.ok(names.includes('docs.yml'))
  assert.ok(names.includes('docs-check.yml'))
})

test('docs.yml still declares the Docs site workflow with build and deploy jobs', () => {
  const text = docsYmlText()
  assert.match(text, /^name: Docs site$/m)
  assert.match(text, /^on:\n  push:\n    branches: \[main\]/m)
  assert.match(text, /^  workflow_dispatch:$/m)
  assert.match(text, /^jobs:\n  build:/m)
  assert.match(text, /^  deploy:\n    needs: build$/m)
})

// --- AC-2: the broken file from main is rejected, the fixed file passes ----------------------

test('the unquoted line from main is rejected at line 49, column 54', () => {
  const broken = brokenDocsYmlText()
  assert.equal(broken.split('\n')[48], BROKEN_LINE)
  assert.deepEqual(findYamlError(broken), {
    line: 49,
    column: 54,
    message: 'mapping values are not allowed here',
  })
})

test('pnpm docs:check fails on main docs.yml and passes on the fixed docs.yml', () => {
  const brokenWorkflow = brokenDocsYmlText()
  const fixedWorkflow = docsYmlText()

  withFixture({ '.github/workflows/docs.yml': brokenWorkflow }, (dir) => {
    const { status, report } = runChecker(dir)
    assert.equal(status, 1)
    const hits = report.problems.filter((p) => p.rule === 'E-WORKFLOW-YAML')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].file, '.github/workflows/docs.yml')
    assert.equal(hits[0].line, 49)
    assert.match(hits[0].message, /mapping values are not allowed here \(line 49, column 54\)/)
  })

  withFixture({ '.github/workflows/docs.yml': fixedWorkflow }, (dir) => {
    const { status, report } = runChecker(dir)
    assert.equal(status, 0, JSON.stringify(report.problems, null, 2))
    assert.equal(report.problems.filter((p) => p.rule === 'E-WORKFLOW-YAML').length, 0)
  })
})

// --- validator coverage: valid constructs used by GitHub workflows ---------------------------

test('accepts the YAML constructs used by GitHub workflow files', () => {
  const valid = {
    'flow sequence with quotes': "branches: [main, 'release/**']\npaths: [\"a: b\", 'c: d']\n",
    'multiline flow sequence': "on:\n  push:\n    paths: [\n      'docs-site/**',\n      '.github/workflows/docs.yml'\n    ]\n",
    'expression value': 'group: docs-check-${{ github.ref }}\nif: ${{ github.event_name == \'push\' }}\n',
    'quoted value with colon': 'name: "Show Node version (package.json engines: >=24.22.3)"\n',
    'single quoted value with colon': "name: 'Show Node version (package.json engines: >=24.22.3)'\n",
    'block scalar with colons': "jobs:\n  build:\n    steps:\n      - run: |\n          echo \"a: b\"\n          node --version\n",
    'folded block scalar': 'description: >-\n  line one\n  line two: still text\n',
    'comment after a value': 'node-version: 24 # engine\n',
    'hash inside a plain scalar': 'tag: foo#bar\n',
    'empty value (null)': 'on:\n  workflow_dispatch:\npermissions:\n',
    'sequence of mappings': 'steps:\n  - uses: actions/checkout@v7\n  - uses: actions/setup-node@v7\n    with:\n      node-version: 24\n',
    'sequence at the same indent as its key': 'jobs:\n- build\n- deploy\n',
    'quoted key with colon': "'a: b': c\n",
    'nested flow mapping': 'with:\n  x: [a, {b: c}]\n',
    'empty flow collections': 'a: []\nb: {}\n',
    'document markers': '---\nname: x\n...\n',
    'anchor with nested mapping': 'defaults: &d\n  a: 1\nb:\n  <<: *d\n',
    'comments and blank lines': '# header\n\na: 1\n\n# between\nb: 2\n',
  }
  for (const [name, text] of Object.entries(valid)) {
    assert.equal(findYamlError(text), null, `expected valid YAML: ${name}`)
  }
})

// --- validator coverage: syntax errors -------------------------------------------------------

test('rejects YAML syntax errors with a line and message', () => {
  const cases = [
    ['unquoted colon in plain scalar', 'name: Show Node version (package.json engines: >=24.22.3)\n', 1, 'mapping values are not allowed here'],
    ['colon at end of plain scalar', 'name: foo:\n', 1, 'mapping values are not allowed here'],
    ['colon in an unquoted run command', 'run: echo "a: b"\n', 1, 'mapping values are not allowed here'],
    ['tab indentation', 'a:\n\tb: 1\n', 2, "found character '\\t' that cannot start any token"],
    ['missing colon in a block mapping', 'foo: bar\nbaz\n', 2, "could not find expected ':'"],
    ['bad dedent', 'a:\n  b: 1\n c: 2\n', 3, 'bad indentation of a mapping entry'],
    ['unterminated single quote', "name: 'oops\n", 1, 'found unexpected end of stream'],
    ['unterminated flow sequence', 'branches: [main\n', 1, 'found unexpected end of stream'],
    ['mismatched flow bracket', 'branches: [main}\n', 1, "expected ']', but got '}'"],
    ['sequence entry inside a plain value', 'name: - x\n', 1, 'sequence entries are not allowed here'],
    ['nested mapping after an inline plain value', 'name: foo\n  bar: 1\n', 2, 'mapping values are not allowed here'],
  ]
  for (const [name, text, line, message] of cases) {
    const failure = findYamlError(text)
    assert.ok(failure, `expected invalid YAML: ${name}`)
    assert.equal(failure.line, line, `${name}: line`)
    assert.match(failure.message, new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${name}: message`)
  }
})

// --- AC-2: PR stage wiring -------------------------------------------------------------------

function globToRegExp(glob) {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]
    if (ch === '*' && glob[i + 1] === '*') {
      out += '.*'
      i++
    } else if (ch === '*') {
      out += '[^/]*'
    } else if (ch === '?') {
      out += '[^/]'
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${out}$`)
}

test('docs-check.yml runs on pull requests that touch workflow files', () => {
  const text = fs.readFileSync(path.join(WORKFLOWS, 'docs-check.yml'), 'utf8')
  const prBlock = /on:\n  pull_request:\n    paths:\n((?:      - .*\n)+)/.exec(text)
  assert.ok(prBlock, 'docs-check.yml should declare pull_request.paths')
  const patterns = [...prBlock[1].matchAll(/^      - '([^']+)'$/gm)].map((m) => m[1])
  assert.ok(
    patterns.some((pattern) => globToRegExp(pattern).test('.github/workflows/docs.yml')),
    `no pull_request path pattern matches .github/workflows/docs.yml: ${patterns.join(', ')}`,
  )
  assert.ok(patterns.some((pattern) => globToRegExp(pattern).test('.github/workflows/docs-check.yml')))
  assert.match(text, /- run: pnpm docs:check\n/)
  assert.match(text, /- run: pnpm docs:test\n/)
})
