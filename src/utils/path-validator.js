const path = require('path');
const fs = require('fs');

function resolveThroughExistingAncestors(target) {
  let current = target;
  const remaining = [];

  while (true) {
    try {
      fs.lstatSync(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      remaining.push(path.basename(current));
      current = parent;
      continue;
    }
    return path.join(fs.realpathSync(current), ...remaining.reverse());
  }
}

function isWithin(baseDir, targetPath) {
  const relative = path.relative(baseDir, targetPath);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * Validates that a resolved path stays within a base directory (containment check).
 * Prevents path traversal and absolute external paths.
 * @param {string} baseDir - The allowed root directory
 * @param {string} targetPath - The path to validate
 * @returns {string} The validated absolute path
 * @throws {Error} If path escapes baseDir or is invalid
 */
function validatePathContainment(baseDir, targetPath) {
  if (!baseDir || typeof baseDir !== 'string') {
    throw new Error('baseDir must be a non-empty string');
  }
  if (!targetPath || typeof targetPath !== 'string') {
    throw new Error('targetPath must be a non-empty string');
  }

  const baseDirResolved = path.resolve(baseDir);
  const relativeTarget = path.isAbsolute(targetPath)
    ? path.relative(baseDirResolved, targetPath)
    : targetPath;
  const segments = relativeTarget.split(/[\\/]+/).filter((segment) => segment && segment !== '.');
  if (
    path.isAbsolute(relativeTarget)
    || segments.some((segment) => segment === '..' || segment.includes('\0'))
  ) {
    throw new Error(
      `Path traversal blocked: "${targetPath}" resolves outside allowed directory "${baseDirResolved}"`
    );
  }
  const targetResolved = segments.length
    ? `${baseDirResolved}${path.sep}${segments.join(path.sep)}`
    : baseDirResolved;

  const realBase = resolveThroughExistingAncestors(baseDirResolved);
  const realTarget = resolveThroughExistingAncestors(targetResolved);
  if (!isWithin(realBase, realTarget)) {
    throw new Error(
      `Path traversal through a symbolic link blocked: "${targetPath}" resolves outside allowed directory "${realBase}"`
    );
  }

  return targetResolved;
}

module.exports = { validatePathContainment };
