import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, delimiter } from 'node:path'
import { logger } from '../logger'

/**
 * Разрешение PATH и бинарей для запуска CLI (follow-up A2).
 *
 * GUI-приложение macOS, запущенное из Finder/Applications, не наследует PATH из
 * пользовательского shell — поэтому `npx`/`skills` из `/opt/homebrew/bin` не находятся.
 * Здесь мы один раз при старте собираем расширенный PATH: PATH из login-shell +
 * стандартные каталоги + npm-global — и используем его при spawn CLI.
 */

/** Стандартные каталоги бинарей (Homebrew ARM/Intel + системные). */
const STANDARD_BIN_DIRS =
  process.platform === 'win32'
    ? []
    : [
        '/opt/homebrew/bin',
        '/opt/homebrew/sbin',
        '/usr/local/bin',
        '/usr/local/sbin',
        '/usr/bin',
        '/bin',
        '/usr/sbin',
        '/sbin'
      ]

let cachedPath: string | null = null

/**
 * Маркеры вокруг значения `$PATH`: интерактивный shell (`-ilc`) читает `.zshrc`/`.bashrc`,
 * а те часто печатают в stdout свои баннеры (приветствия, список tmux-сессий, версии).
 * Без маркеров баннер попадал в PATH первой «записью», и `posix_spawn` для такого пути
 * возвращал ENAMETOOLONG — libuv прерывает перебор PATH на любой ошибке кроме
 * ENOENT/EACCES/ENOTDIR, поэтому git не находился вовсе (все git-источники падали).
 */
const PATH_MARKER_START = '__SKILL_SYNC_PATH_START__'
const PATH_MARKER_END = '__SKILL_SYNC_PATH_END__'

/** Вырезает значение PATH между маркерами; null — маркеров нет (shell ничего не вывел). */
export function extractMarkedPath(out: string): string | null {
  const start = out.indexOf(PATH_MARKER_START)
  if (start < 0) return null
  const from = start + PATH_MARKER_START.length
  const end = out.indexOf(PATH_MARKER_END, from)
  if (end < 0) return null
  return out.slice(from, end).trim() || null
}

/**
 * Пригодная запись PATH: абсолютный путь без управляющих символов и в пределах PATH_MAX.
 * Мусор (баннеры shell, обрывки строк) отбрасываем — иначе он ломает spawn целиком.
 */
export function isSanePathEntry(entry: string): boolean {
  if (!entry.startsWith('/')) return false
  if (entry.length >= 1024) return false
  // Управляющие символы: переводы строк и ESC-последовательности цветного вывода shell.
  return !/[\u0000-\u001f\u007f]/.test(entry)
}

/** Получает PATH из login-interactive shell пользователя. null — если не удалось. */
function loginShellPath(): Promise<string | null> {
  if (process.platform === 'win32') return Promise.resolve(null)
  const shell = process.env.SHELL || '/bin/zsh'
  const script = `printf '${PATH_MARKER_START}%s${PATH_MARKER_END}' "$PATH"`
  return new Promise((resolve) => {
    try {
      const child = spawn(shell, ['-ilc', script], {
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000
      })
      let out = ''
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()))
      child.on('error', () => resolve(null))
      child.on('close', () => resolve(extractMarkedPath(out)))
    } catch {
      resolve(null)
    }
  })
}

/**
 * Инициализирует расширенный PATH (login-shell + стандартные каталоги + npm-global) и кеширует.
 * Вызывается один раз при старте приложения. Идемпотентно.
 */
export async function initEnvPath(): Promise<string> {
  const parts: string[] = []
  const shellPath = await loginShellPath()
  if (shellPath) parts.push(...shellPath.split(delimiter))
  if (process.env.PATH) parts.push(...process.env.PATH.split(delimiter))
  parts.push(...STANDARD_BIN_DIRS)
  parts.push(join(homedir(), '.local', 'bin'))
  parts.push(join(homedir(), '.npm-global', 'bin'))

  const seen = new Set<string>()
  const merged = parts.filter((p) => p && isSanePathEntry(p) && !seen.has(p) && (seen.add(p), true))
  const dropped = parts.filter((p) => p && !isSanePathEntry(p)).length
  cachedPath = merged.join(delimiter)
  logger.info('PATH для CLI инициализирован', {
    entries: merged.length,
    fromLoginShell: Boolean(shellPath),
    dropped
  })
  return cachedPath
}

/** Текущий расширенный PATH (после initEnvPath); fallback — process.env.PATH. */
export function resolvedPath(): string {
  return cachedPath ?? process.env.PATH ?? ''
}

/**
 * Резолвит абсолютный путь исполняемого файла в расширенном PATH.
 * Абсолютный/относительный путь с разделителем — проверяется как есть. null — не найден.
 */
export function resolveBinary(name: string): string | null {
  if (name.includes('/') || name.includes('\\')) return existsSync(name) ? name : null
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : ['']
  for (const dir of resolvedPath().split(delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const full = join(dir, name + ext)
      if (existsSync(full)) return full
    }
  }
  return null
}
