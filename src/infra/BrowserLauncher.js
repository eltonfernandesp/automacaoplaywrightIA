'use strict';

const childProcess = require('child_process');
const { normalizeServerPort } = require('./ServerPort');

function browserCommand(url, platform = process.platform) {
  const match = typeof url === 'string' && /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(url);
  if (!match || match[0] !== url) throw new TypeError('URL da interface invalida.');
  normalizeServerPort(match[1]);
  if (platform === 'win32') return { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] };
  return { file: platform === 'darwin' ? 'open' : 'xdg-open', args: [url] };
}

async function openBrowser(url) {
  const { file, args } = browserCommand(url);
  return new Promise((resolve, reject) => {
    childProcess.execFile(file, args, { shell: false, windowsHide: true }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

module.exports = { browserCommand, openBrowser };
