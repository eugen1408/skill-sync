import type { JobContext } from '../../src/main/jobs/JobRunner'

/** Контекст задачи без отмены и без стрима логов. */
export function makeJobContext(over: Partial<JobContext> = {}): JobContext {
  return {
    jobId: 'j',
    signal: new AbortController().signal,
    progress() {},
    log() {},
    throwIfCancelled() {},
    ...over
  }
}
