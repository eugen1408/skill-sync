import { describe, it, expect } from 'vitest'
import {
  parseGitSourceInput,
  gitRepoWebUrl,
  isSshUrl,
  isRemoteUrl,
  gitHost
} from '../src/shared/domain/gitSource'

describe('gitRepoWebUrl', () => {
  it('SSH scp-подобный → HTTPS', () => {
    expect(gitRepoWebUrl('git@github.com:vercel-labs/agent-skills.git')).toBe(
      'https://github.com/vercel-labs/agent-skills'
    )
    expect(gitRepoWebUrl('git@gitlab.rt-dc.ru:clouds/llm-skill-pybotx.git')).toBe(
      'https://gitlab.rt-dc.ru/clouds/llm-skill-pybotx'
    )
  })
  it('ssh:// → HTTPS', () => {
    expect(gitRepoWebUrl('ssh://git@git.skbkontur.ru/mobile/agent-skills.git')).toBe(
      'https://git.skbkontur.ru/mobile/agent-skills'
    )
  })
  it('HTTPS — как есть, без .git и хвостовых слэшей', () => {
    expect(gitRepoWebUrl('https://github.com/x/y.git')).toBe('https://github.com/x/y')
    expect(gitRepoWebUrl('https://github.com/x/y/')).toBe('https://github.com/x/y')
  })
  it('мусор → null', () => {
    expect(gitRepoWebUrl('')).toBeNull()
  })
})

describe('parseGitSourceInput', () => {
  it('HTTPS-репозиторий', () => {
    expect(parseGitSourceInput('https://github.com/vercel-labs/agent-skills')).toEqual({
      url: 'https://github.com/vercel-labs/agent-skills',
      ref: null,
      subpath: null,
      authMode: 'https',
      // Имя источника — полный путь репозитория (owner/repo), см. formatRepoName.
      name: 'vercel-labs/agent-skills'
    })
  })

  it('HTTPS с .git', () => {
    const p = parseGitSourceInput('https://github.com/o/repo.git')!
    expect(p.url).toBe('https://github.com/o/repo.git')
    expect(p.name).toBe('o/repo')
    expect(p.authMode).toBe('https')
  })

  it('SSH scp-подобный', () => {
    expect(parseGitSourceInput('git@github.com:vercel-labs/agent-skills.git')).toMatchObject({
      url: 'git@github.com:vercel-labs/agent-skills.git',
      authMode: 'ssh',
      name: 'vercel-labs/agent-skills'
    })
  })

  it('GitHub tree-ссылка → ref + subpath', () => {
    expect(parseGitSourceInput('https://github.com/o/repo/tree/main/skills/react')).toEqual({
      url: 'https://github.com/o/repo',
      ref: 'main',
      subpath: 'skills/react',
      authMode: 'https',
      name: 'o/repo'
    })
  })

  it('GitHub blob-ссылка тоже разбирается', () => {
    const p = parseGitSourceInput('https://github.com/o/repo/blob/dev/a/b')!
    expect(p.ref).toBe('dev')
    expect(p.subpath).toBe('a/b')
  })

  it('GitLab /-/tree/ ссылка', () => {
    const p = parseGitSourceInput('https://gitlab.com/g/repo/-/tree/main/pkg')!
    expect(p.url).toBe('https://gitlab.com/g/repo')
    expect(p.ref).toBe('main')
    expect(p.subpath).toBe('pkg')
  })

  it('shorthand owner/repo → GitHub HTTPS', () => {
    expect(parseGitSourceInput('vercel-labs/agent-skills')).toMatchObject({
      url: 'https://github.com/vercel-labs/agent-skills',
      authMode: 'https',
      name: 'vercel-labs/agent-skills'
    })
  })

  it('пустой/мусорный ввод → null', () => {
    expect(parseGitSourceInput('   ')).toBeNull()
    expect(parseGitSourceInput('')).toBeNull()
  })
})

describe('предикаты git-URL', () => {
  it('isSshUrl', () => {
    expect(isSshUrl('git@github.com:o/r.git')).toBe(true)
    expect(isSshUrl('ssh://git@host/o/r.git')).toBe(true)
    expect(isSshUrl('https://github.com/o/r')).toBe(false)
    expect(isSshUrl('/local/path')).toBe(false)
  })

  it('isRemoteUrl отличает удалённый репозиторий от локального пути', () => {
    expect(isRemoteUrl('https://github.com/o/r.git')).toBe(true)
    expect(isRemoteUrl('git@gitlab.example:o/r.git')).toBe(true)
    expect(isRemoteUrl('/Users/me/skills')).toBe(false)
    expect(isRemoteUrl('')).toBe(false)
  })

  it('gitHost', () => {
    expect(gitHost('https://GitHub.com/o/r')).toBe('github.com')
    expect(gitHost('http://git.corp.local:8080/o/r')).toBe('git.corp.local:8080')
    expect(gitHost('git@github.com:o/r.git')).toBeNull()
  })
})
