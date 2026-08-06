import { mt } from '../../i18n'
import type { Locale } from '@shared/i18n/messages'

import type { Source, RawSkill } from '@shared/domain/source'
import { makeAppError } from '@shared/domain/error'
import { isRemoteUrl } from '@shared/domain/gitSource'
import type { SourceAdapter, IndexContext } from '../types'
import type { GitCache } from '../gitCache'
import { discoverSkills } from '../skillDiscovery'
import { parseGithubRepo } from '../../version/parseRepo'

/**
 * Git-источник (в т.ч. корпоративный): клонирует/обновляет репозиторий через GitCache,
 * затем обнаруживает SKILL.md. Учитывает ref (branch/tag) и subpath.
 */
export class GitSourceAdapter implements SourceAdapter {
  readonly type = 'git' as const
  readonly supportsWatch = false

  /**
   * `locale` — функция, а не значение: язык берётся из настроек в момент показа сообщения.
   * Раньше здесь стояло `resolveLocale('system')`, то есть язык ОС в обход выбора в UI.
   */
  constructor(
    private readonly cache: GitCache,
    private readonly locale: () => Locale
  ) {}

  async validate(source: Source): Promise<void> {
    const url = source.config.url?.trim()
    if (!url) throw makeAppError('SOURCE_UNAVAILABLE', mt(this.locale(), 'source.noGitUrl'))
    const looksLikeGit = isRemoteUrl(url) || Boolean(parseGithubRepo(url))
    if (!looksLikeGit) {
      throw makeAppError('SOURCE_UNAVAILABLE', mt(this.locale(), 'source.notGitUrl'))
    }
  }

  async listSkills(source: Source, ctx: IndexContext): Promise<RawSkill[]> {
    const dir = await this.cache.ensure(source, ctx)
    ctx.progress(null, mt(this.locale(), 'source.indexingProgress', { name: source.name }))
    const skills = await discoverSkills(dir)
    const ref = source.config.ref?.trim() || null
    return skills.map((s) => ({ ...s, ref }))
  }
}
