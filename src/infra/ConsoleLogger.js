'use strict';

const { Logger } = require('../core/ports');

/** Logger de console com prefixo, mantendo o core livre de I/O. */
class ConsoleLogger extends Logger {
  constructor(prefix = 'qa-skill') {
    super();
    this.prefix = prefix;
  }

  info(...args) {
    console.log(`[${this.prefix}]`, ...args);
  }

  warn(...args) {
    console.warn(`[${this.prefix}]`, ...args);
  }

  error(...args) {
    console.error(`[${this.prefix}]`, ...args);
  }
}

module.exports = { ConsoleLogger };
