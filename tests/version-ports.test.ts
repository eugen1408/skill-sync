import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Регрессия: version/ports.ts вызывал `execFile('git', …)` напрямую, без расширенного PATH и
// без абсолютного пути к бинарю. В приложении, запущенном из Finder (GUI не наследует
// shell-PATH), git не находился, ошибка глоталась в `catch`, и все стратегии версий молча
// отдавали пустой результат — у каждого skill висело «Неизвестно» без объяснения причины.
const runGit = vi.fn(async () => ({ stdout: '', stderr: '' }))

vi.mock('../src/main/installer/exec', () => ({
  runGit: (...args: unknown[]) => runGit(...(args as [])),
  gitBinary: () => '/usr/bin/git',
  gitEnv: () => ({ PATH: '/extended' })
}))

const { createVersionPorts, computeFolderHash } = await import('../src/main/version/ports')

beforeEach(() => runGit.mockClear())

describe('version ports: git', () => {
  it('listRemoteTags идёт через общий runGit', async () => {
    runGit.mockResolvedValueOnce({
      stdout: 'sha1\trefs/tags/v1.0.0\nsha2\trefs/tags/v1.1.0\n',
      stderr: ''
    })
    const tags = await createVersionPorts().git.listRemoteTags('https://github.com/o/r.git')
    expect(tags).toEqual(['v1.0.0', 'v1.1.0'])
    expect(runGit).toHaveBeenCalledWith(
      ['ls-remote', '--tags', '--refs', 'https://github.com/o/r.git'],
      expect.objectContaining({ timeout: expect.any(Number) })
    )
  })

  it('getRemoteRefSha идёт через общий runGit', async () => {
    runGit.mockResolvedValueOnce({ stdout: 'abc123\trefs/heads/main\n', stderr: '' })
    const sha = await createVersionPorts().git.getRemoteRefSha('git@host:o/r.git', 'main')
    expect(sha).toBe('abc123')
    expect(runGit).toHaveBeenCalledWith(
      ['ls-remote', 'git@host:o/r.git', 'main'],
      expect.anything()
    )
  })

  it('lastCommitShaForPath идёт через общий runGit', async () => {
    runGit.mockResolvedValueOnce({ stdout: 'deadbeef\n', stderr: '' })
    const sha = await createVersionPorts().git.lastCommitShaForPath('/clone', 'skills/a')
    expect(sha).toBe('deadbeef')
    expect(runGit).toHaveBeenCalledWith(
      ['-C', '/clone', 'log', '-1', '--format=%H', '--', 'skills/a'],
      expect.anything()
    )
  })

  it('падение git не роняет проверку версий (пустой результат)', async () => {
    runGit.mockRejectedValueOnce(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))
    expect(await createVersionPorts().git.listRemoteTags('https://x/y.git')).toEqual([])
  })
})

describe('gitEnv / gitBinary', () => {
  it('gitEnv отдаёт расширенный PATH, gitBinary — абсолютный путь при наличии git', async () => {
    vi.resetModules()
    vi.doUnmock('../src/main/installer/exec')
    const real = await import('../src/main/installer/exec')
    const { resolvedPath } = await import('../src/main/installer/resolvePath')
    expect(real.gitEnv().PATH).toBe(resolvedPath())
    // В CI git есть; путь либо абсолютный, либо fallback 'git' — но не пустая строка.
    expect(real.gitBinary().length).toBeGreaterThan(0)
  })
})

describe('computeFolderHash', () => {
  it('игнорирует __pycache__ и dot-каталоги при расчёте хэша', async () => {
    const a = mkdtempSync(join(tmpdir(), 'skillsync-hash-a-'))
    const b = mkdtempSync(join(tmpdir(), 'skillsync-hash-b-'))
    try {
      mkdirSync(join(a, 'scripts'), { recursive: true })
      writeFileSync(join(a, 'SKILL.md'), 'hello')
      writeFileSync(join(a, 'scripts', 'run.py'), 'print(1)')

      mkdirSync(join(b, 'scripts', '__pycache__'), { recursive: true })
      writeFileSync(join(b, 'SKILL.md'), 'hello')
      writeFileSync(join(b, 'scripts', 'run.py'), 'print(1)')
      writeFileSync(join(b, 'scripts', '__pycache__', 'run.cpython-315.pyc'), 'bytecode')

      expect(await computeFolderHash(a)).toBe(await computeFolderHash(b))
    } finally {
      rmSync(a, { recursive: true, force: true })
      rmSync(b, { recursive: true, force: true })
    }
  })
})
