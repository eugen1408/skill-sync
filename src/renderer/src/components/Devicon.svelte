<script lang="ts" module>
  // Наборы-константы на уровне модуля: внутри $derived они пересоздавались на каждый
  // ререндер каждой карточки.
  const LINE_ONLY = new Set(['detaspace', 'dot', 'tomcat'])
  // В devicon.min.css у этих иконок есть только `*-plain-wordmark`, без `*-plain`.
  const PLAIN_WORDMARK_ONLY = new Set(['awk', 'knockout', 'less', 'pyscript', 'splunk', 'stata'])
  const ORIGINAL_ONLY = new Set([
    'algolia',
    'blender',
    'codeac',
    'contao',
    'electron',
    'emacs',
    'express',
    'feathersjs',
    'fortran',
    'ghost',
    'ionic',
    'mongoose',
    'nuget',
    'purescript',
    'reactnative',
    'ros',
    'shopware',
    'stylus',
    'tensorflow',
    'threejs',
    'unix',
    'webflow'
  ])
</script>

<script lang="ts">
  import { getIconForSkill } from '../lib/deviconMatcher'

  let {
    skillId,
    description,
    class: className = ''
  } = $props<{
    skillId: string
    description?: string | null
    class?: string
  }>()

  // Реактивно вычисляем имя иконки. Если нет — возвращаем null.
  let iconName = $derived(getIconForSkill(skillId, description))

  let suffix = $derived.by(() => {
    if (!iconName) return ''
    if (LINE_ONLY.has(iconName)) return 'line'
    if (ORIGINAL_ONLY.has(iconName)) return 'original'
    if (PLAIN_WORDMARK_ONLY.has(iconName)) return 'plain-wordmark'

    return 'plain'
  })
</script>

{#if iconName}
  <i class="devicon-{iconName}-{suffix} colored {className}"></i>
{/if}
