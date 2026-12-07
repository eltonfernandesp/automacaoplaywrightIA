'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validatePathContainment } = require('../../src/utils/path-validator');

const TEMP_DIRECTORY_PREFIX = 'qa-test-sandbox-';

function safeTestPath(root, ...parts) {
  return validatePathContainment(root, parts.join(path.sep));
}

function createTempDirectory() {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), TEMP_DIRECTORY_PREFIX));
}

function removeTempDirectory(directory) {
  const tempRoot = fs.realpathSync(os.tmpdir());
  const safeDirectory = validatePathContainment(tempRoot, directory);
  if (path.dirname(safeDirectory) !== tempRoot || !path.basename(safeDirectory).startsWith(TEMP_DIRECTORY_PREFIX)) {
    throw new Error('Refusing to remove a path outside the named test sandbox.');
  }
  fs.rmSync(safeDirectory, { recursive: true, force: true });
}

function removeTestDirectory(root, directory) {
  fs.rmdirSync(safeTestPath(root, directory));
}

function renameTestPath(root, source, destination) {
  fs.renameSync(safeTestPath(root, source), safeTestPath(root, destination));
}

function createTestSymlink(root, target, link, type) {
  fs.symlinkSync(safeTestPath(root, target), safeTestPath(root, link), type);
}

function createTestDirectory(root, directory, options) {
  fs.mkdirSync(safeTestPath(root, directory), options);
}

function readTestFile(root, file, options) {
  return fs.readFileSync(safeTestPath(root, file), options);
}

function writeTestFile(root, file, content, options) {
  fs.writeFileSync(safeTestPath(root, file), content, options);
}

function appendTestFile(root, file, content, options) {
  fs.appendFileSync(safeTestPath(root, file), content, options);
}

function testPathExists(root, ...parts) {
  return fs.existsSync(safeTestPath(root, ...parts));
}

function readTestDirectory(root, ...parts) {
  let options;
  if (parts.length > 1 && (parts[parts.length - 1] === undefined || typeof parts[parts.length - 1] === 'object')) {
    options = parts.pop();
  }
  return fs.readdirSync(safeTestPath(root, ...parts), options);
}

let browserProbe;

/** Verifica uma unica vez se algum Chrome/Edge/Chromium abre (Windows, macOS ou Linux). */
function browserAvailable() {
  if (!browserProbe) {
    browserProbe = (async () => {
      const { chromium } = require('playwright-core');
      const executablePath = process.env.QA_SKILL_BROWSER_PATH;
      const attempts = executablePath ? [{ executablePath }] : [{ channel: 'msedge' }, { channel: 'chrome' }, {}];
      for (const options of attempts) {
        try {
          const browser = await chromium.launch({ headless: true, ...options });
          await browser.close();
          return true;
        } catch (_) { /* tenta o proximo */ }
      }
      return false;
    })();
  }
  return browserProbe;
}

module.exports = {
  browserAvailable,
  appendTestFile,
  createTestDirectory,
  createTestSymlink,
  createTempDirectory,
  readTestDirectory,
  readTestFile,
  removeTestDirectory,
  removeTempDirectory,
  renameTestPath,
  safeTestPath,
  testPathExists,
  writeTestFile,
};
