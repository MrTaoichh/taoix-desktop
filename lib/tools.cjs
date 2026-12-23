'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  'coverage',
  '.taoix',
  '.codex',
]);
const TEXT_EXTENSIONS = new Set([
  '.js', '.cjs', '.mjs', '.jsx', '.ts', '.tsx', '.json', '.jsonc', '.md', '.txt',
  '.css', '.scss', '.less', '.html', '.htm', '.xml', '.yml', '.yaml', '.toml',
  '.ini', '.cfg', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.cs', '.c', '.h',
  '.cpp', '.hpp', '.sh', '.ps1', '.bat', '.cmd', '.sql', '.vue', '.svelte',
]);

const READ_FILE = {
  type: 'function',
  name: 'read_file',
  description: 'Read a UTF-8 text file from the workspace. Returns line-numbered contents. Read files before editing them.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path relative to the workspace root (or an absolute path inside it).' },
      start_line: { type: 'integer', description: 'Optional 1-based first line to return.' },
      end_line: { type: 'integer', description: 'Optional 1-based last line to return.' },
    },
    required: ['path'],
    additionalProperties: false,
  },
};

const LIST_FILES = {
  type: 'function',
  name: 'list_files',
  description: 'List files in the workspace. Useful for discovering the project layout before reading files.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Optional subdirectory relative to the workspace root. Defaults to the root.' },
      max_depth: { type: 'integer', description: 'Optional recursion depth, 1 to 8. Defaults to 4.' },
    },
    additionalProperties: false,
  },
};

const SEARCH_FILES = {
  type: 'function',
  name: 'search_files',
  description: 'Search text files in the workspace for a literal string (case-insensitive). Returns path:line snippets.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Literal text to search for.' },
      path: { type: 'string', description: 'Optional subdirectory relative to the workspace root.' },
    },
    required: ['query'],
    additionalProperties: false,
  },
};

const WRITE_FILE = {
  type: 'function',
  name: 'write_file',
  description: 'Create or replace a UTF-8 text file inside the workspace. Read an existing file first and preserve unrelated content.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path relative to the workspace root.' },
      content: { type: 'string', description: 'Complete new contents of the file.' },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
};

const RUN_COMMAND = {
  type: 'function',
  name: 'run_command',
  description: 'Run a PowerShell command in the workspace root. Use it to inspect, test, build, or run programs. Prefer non-interactive commands.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'PowerShell command text.' },
    },
    required: ['command'],
    additionalProperties: false,
  },
};

const UPDATE_PLAN = {
  type: 'function',
  name: 'update_plan',
  description: 'Maintain a short visible task plan for multi-step work. Use it once at the start and update step statuses as work progresses.',
  parameters: {
    type: 'object',
    properties: {
      explanation: { type: 'string', description: 'Optional one-line explanation of the plan.' },
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: 12,
        items: {
          type: 'object',
          properties: {
            step: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
          },
          required: ['step', 'status'],
          additionalProperties: false,
        },
      },
    },
    required: ['steps'],
    additionalProperties: false,
  },
};

function toolsForPermission(permission) {
  const tools = [LIST_FILES, READ_FILE, SEARCH_FILES, UPDATE_PLAN];
  if (permission !== 'readonly') tools.push(WRITE_FILE, RUN_COMMAND);
  return tools;
}

class ToolError extends Error {}

function resolveInside(cwd, inputPath) {
  const root = path.resolve(cwd || process.cwd());
  const candidate = path.resolve(root, inputPath || '.');
  const relative = path.relative(root, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ToolError(`Path is outside the workspace: ${inputPath}`);
  }
  return candidate;
}

function toRel(cwd, absolutePath) {
  const root = path.resolve(cwd || process.cwd());
  const relative = path.relative(root, absolutePath) || '.';
  return relative.split(path.sep).join('/');
}

function walkFiles(rootDir, maxDepth, visitor) {
  const root = path.resolve(rootDir);
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === '.git' && depth === 0) continue;
      if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth + 1 < maxDepth) queue.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile()) {
        if (visitor(full) === false) return;
      }
    }
  }
}

function listFiles(args, ctx) {
  const cwd = path.resolve(ctx.cwd || process.cwd());
  const start = resolveInside(cwd, args.path || '.');
  const stat = fs.statSync(start);
  const maxDepth = Math.max(1, Math.min(8, Number(args.max_depth) || 4));
  const results = [];
  let truncated = false;
  const visitRoot = (target) => {
    if (stat.isFile()) {
      results.push(toRel(cwd, target));
      return;
    }
    const queue = [target];
    let rootDepth = 0;
    const depthByDir = new Map([[target, 0]]);
    while (queue.length) {
      const dir = queue.shift();
      const depth = depthByDir.get(dir);
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth + 1 < maxDepth) {
            depthByDir.set(full, depth + 1);
            queue.push(full);
          }
        } else if (entry.isFile()) {
          results.push(toRel(cwd, full));
          if (results.length >= 260) {
            truncated = true;
            return;
          }
        }
      }
    }
  };
  visitRoot(start);
  const header = `${toRel(cwd, start) || '.'}/`;
  return {
    output:
      (results.length ? results.join('\n') : '(empty directory)') +
      (truncated ? '\n… truncated after 260 files' : ''),
    info: { count: results.length, truncated, listingRoot: header },
  };
}

function readFile(args, ctx) {
  const cwd = path.resolve(ctx.cwd || process.cwd());
  if (!args.path) throw new ToolError('path is required');
  const target = resolveInside(cwd, args.path);
  const stat = fs.statSync(target);
  if (stat.isDirectory()) throw new ToolError(`Not a file: ${args.path}`);
  if (stat.size > 1024 * 1024) throw new ToolError(`File is too large (${stat.size} bytes): ${args.path}`);
  const content = fs.readFileSync(target, 'utf8');
  const lines = content.split(/\r?\n/);
  const start = Math.max(1, Number(args.start_line) || 1);
  const end = Math.min(lines.length, Number(args.end_line) || Math.min(lines.length, 500));
  const numbered = [];
  for (let i = start; i <= end; i += 1) {
    numbered.push(`${String(i).padStart(4, ' ')} | ${lines[i - 1]}`);
  }
  let output = numbered.join('\n');
  if (end < lines.length) output += `\n… ${lines.length - end} more lines (read with start_line/end_line)`;
  if (!output) output = '(empty file)';
  return { output, info: { path: toRel(cwd, target), totalLines: lines.length } };
}

function isProbablyTextFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) return true;
  const base = path.basename(filePath).toLowerCase();
  return ['dockerfile', 'makefile', 'license', 'readme', 'agents.md', '.gitignore', '.env'].includes(base);
}

function searchFiles(args, ctx) {
  const cwd = path.resolve(ctx.cwd || process.cwd());
  const query = String(args.query || '');
  if (!query) throw new ToolError('query is required');
  const needle = query.toLowerCase();
  const start = resolveInside(cwd, args.path || '.');
  const hits = [];
  let scanned = 0;
  const consider = (file) => {
    if (!isProbablyTextFile(file)) return;
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return;
    }
    if (stat.size > 512 * 1024) return;
    scanned += 1;
    if (scanned > 5000) return false;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    if (text.includes('\u0000')) return;
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (line.toLowerCase().includes(needle)) {
        hits.push(`${toRel(cwd, file)}:${index + 1}: ${line.trim().slice(0, 260)}`);
        if (hits.length >= 80) return false;
      }
    }
    return true;
  };
  const stat = fs.statSync(start);
  if (stat.isFile()) consider(start);
  else walkFiles(start, 8, consider);
  return {
    output: hits.length ? hits.join('\n') : 'No matches.',
    info: { count: hits.length, scanned, truncated: scanned > 5000 || hits.length >= 80 },
  };
}

function writeFile(args, ctx) {
  const cwd = path.resolve(ctx.cwd || process.cwd());
  if (!args.path) throw new ToolError('path is required');
  if (typeof args.content !== 'string') throw new ToolError('content must be a string');
  const target = resolveInside(cwd, args.path);
  let before = null;
  try {
    const stat = fs.statSync(target);
    if (stat.isFile() && stat.size <= 2 * 1024 * 1024) before = fs.readFileSync(target, 'utf8');
  } catch {
    /* new file */
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, args.content, 'utf8');
  return {
    output: `Wrote ${Buffer.byteLength(args.content, 'utf8')} bytes to ${toRel(cwd, target)}.`,
    info: {
      path: toRel(cwd, target),
      before,
      after: args.content,
      created: before === null,
    },
  };
}

function runPowerShell(command, { cwd, signal, timeoutMs = 120000 }) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
    const args =
      process.platform === 'win32'
        ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command]
        : ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command];
    const child = spawn(shell, args, {
      cwd,
      env: { ...process.env, TAOIX_WORKSPACE: cwd },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const limit = 60000;
    const append = (current, chunk) => (current + chunk.toString('utf8')).slice(0, limit);
    child.stdout.on('data', (chunk) => { stdout = append(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = append(stderr, chunk); });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* ignore */ }
    }, timeoutMs);
    const onAbort = () => {
      try { child.kill(); } catch { /* ignore */ }
      const abortError = new Error('Aborted');
      abortError.name = 'AbortError';
      cleanup();
      reject(abortError);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('close', (code) => {
      cleanup();
      const pieces = [];
      if (stdout.trim()) pieces.push(stdout.trimEnd());
      if (stderr.trim()) pieces.push(stderr.trimEnd());
      if (timedOut) pieces.push(`[timed out after ${Math.round(timeoutMs / 1000)}s]`);
      if (code !== 0 && !timedOut) pieces.push(`[exit code: ${code}]`);
      resolve({
        output: pieces.join('\n') || (code === 0 ? '(no output)' : `[exit code: ${code}]`),
        exitCode: timedOut ? null : code,
        timedOut,
        durationMs: Date.now() - started,
      });
    });
  });
}

async function runCommand(args, ctx) {
  if (!args.command) throw new ToolError('command is required');
  const cwd = path.resolve(ctx.cwd || process.cwd());
  const result = await runPowerShell(String(args.command), {
    cwd,
    signal: ctx.signal,
    timeoutMs: 120000,
  });
  return { output: result.output, info: result };
}

async function executeTool(name, args, ctx) {
  switch (name) {
    case 'list_files': return listFiles(args, ctx);
    case 'read_file': return readFile(args, ctx);
    case 'search_files': return searchFiles(args, ctx);
    case 'write_file': return writeFile(args, ctx);
    case 'run_command': return runCommand(args, ctx);
    default: throw new ToolError(`Unknown tool: ${name}`);
  }
}

module.exports = {
  toolsForPermission,
  executeTool,
  ToolError,
  resolveInside,
  toRel,
  IGNORED_DIRS,
};
