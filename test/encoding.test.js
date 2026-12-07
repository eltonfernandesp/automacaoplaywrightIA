'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { ActionType } = require('../src/core/ActionTypes');
const { RecordedAction } = require('../src/core/RecordedAction');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');
const { PlaywrightSpecGenerator } = require('../src/generator/PlaywrightSpecGenerator');
const { FileArtifactWriter } = require('../src/infra/FileArtifactWriter');

const TOOL_ROOT = path.resolve(__dirname, '..');
const PORTABLE_ROOT = path.join(TOOL_ROOT, 'dist', 'QA-Skill-Recorder');
const TEXT_EXTENSIONS = new Set(['.js', '.json', '.md', '.html', '.css', '.feature']);

// Padroes escritos com escapes para que este arquivo nao acuse a si mesmo.
const MOJIBAKE = /\u00C3[\u0080-\u00BF]|\u00C2[\u0080-\u00BF]|\u00E2\u20AC/;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : listFiles(full);
    return TEXT_EXTENSIONS.has(path.extname(entry.name)) ? [full] : [];
  });
}

function sourceFiles() {
  return [
    ...listFiles(path.join(TOOL_ROOT, 'src')),
    ...listFiles(path.join(TOOL_ROOT, 'test')),
    ...listFiles(path.join(TOOL_ROOT, 'scripts')),
    ...listFiles(path.join(TOOL_ROOT, 'bin')),
    path.join(TOOL_ROOT, 'README.md'),
    path.join(TOOL_ROOT, 'qa-skill.config.json'),
  ].filter((file) => fs.existsSync(file));
}

function encodingProblems(buffer) {
  const problems = [];
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) problems.push('BOM UTF-8');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return [...problems, 'bytes UTF-8 invalidos'];
  }
  if (text.includes('\uFFFD')) problems.push('caractere de substituicao U+FFFD');
  const mojibake = text.match(MOJIBAKE);
  if (mojibake) problems.push(`mojibake "${mojibake[0]}"`);
  const control = text.match(CONTROL_CHARS);
  if (control) problems.push(`caractere de controle U+${control[0].charCodeAt(0).toString(16).padStart(4, '0')}`);
  return problems;
}

const relative = (file) => path.relative(TOOL_ROOT, file).replace(/\\/g, '/');
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('arquivos do Recorder sao UTF-8 valido, sem BOM, mojibake ou controles', () => {
  const files = sourceFiles();
  assert.ok(files.length > 40, `poucos arquivos encontrados (${files.length})`);
  const failures = files
    .map((file) => ({ file: relative(file), problems: encodingProblems(fs.readFileSync(file)) }))
    .filter((entry) => entry.problems.length);
  assert.deepEqual(failures, []);
});

test('detector acusa bytes invalidos, BOM e mojibake', () => {
  assert.deepEqual(encodingProblems(Buffer.from([0x61, 0xc3, 0x28])), ['bytes UTF-8 invalidos']);
  assert.deepEqual(encodingProblems(Buffer.from('\uFEFFok', 'utf8')), ['BOM UTF-8']);
  const latin1AsUtf8 = Buffer.from(Buffer.from('Reversão', 'utf8').toString('latin1'), 'utf8');
  assert.match(encodingProblems(latin1AsUtf8).join(), /mojibake/);
  assert.deepEqual(encodingProblems(Buffer.from('Reversão do item, Sênior, ação', 'utf8')), []);
});

test('todos os .js do Recorder compilam', () => {
  const failures = [];
  for (const file of sourceFiles().filter((f) => f.endsWith('.js'))) {
    try {
      const source = fs.readFileSync(file, 'utf8').replace(/^#![^\r\n]*/, '');
      new vm.Script(Module.wrap(source), { filename: file });
    } catch (error) {
      failures.push(`${relative(file)}: ${error.message}`);
    }
  }
  assert.deepEqual(failures, []);
});

test('artefatos gerados com acentos sao gravados em UTF-8 e preservam o texto (round-trip)', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-encoding-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writer = new FileArtifactWriter();
  const actions = [
    new RecordedAction({ type: ActionType.CLICK, label: 'Reversão do item', selector: "a[uib-tooltip='Reversão do Item']" }),
    new RecordedAction({ type: ActionType.FILL, label: 'Observação', selector: '#observacao', value: 'Ação concluída' }),
  ];

  const spec = new PlaywrightSpecGenerator().generate({ featureName: 'Separação', scenarioName: 'Reversão do item', actions });
  assert.equal(spec.fileName, 'separacao-reversao-do-item.spec.js');
  assert.match(spec.fileName, /^[\x20-\x7e]+$/);

  const page = new PageObjectGenerator().generatePageClass({ name: 'Separação', actions });
  const outputs = [
    [path.join(root, 'specs', spec.fileName), spec.content],
    [path.join(root, 'pages', page.fileName || 'SeparacaoPage.js'), page.content || page],
  ];

  for (const [file, content] of outputs) {
    await writer.write(file, content);
    const bytes = fs.readFileSync(file);
    assert.deepEqual(encodingProblems(bytes), [], relative(file));
    assert.ok(bytes.includes(Buffer.from('Reversão', 'utf8')), `${file} perdeu "Reversão"`);
    assert.equal(await writer.read(file), content);
    new vm.Script(Module.wrap(content), { filename: file });
  }
});

test('copia portatil (dist) e identica ao codigo-fonte nos arquivos compartilhados', (t) => {
  if (!fs.existsSync(path.join(PORTABLE_ROOT, 'src'))) {
    t.skip('copia portatil nao encontrada');
    return;
  }
  const divergent = listFiles(path.join(TOOL_ROOT, 'src'))
    .map((file) => ({ file, copy: path.join(PORTABLE_ROOT, path.relative(TOOL_ROOT, file)) }))
    .filter(({ copy }) => fs.existsSync(copy))
    .filter(({ file, copy }) => sha256(file) !== sha256(copy))
    .map(({ file }) => relative(file));
  assert.deepEqual(divergent, []);
});
