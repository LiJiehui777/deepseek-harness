/** Translate workflow cadence into occurrence decisions from the shared scheduler. */
import { createCronScheduleRecord, createDailyScheduleRecord, createEveryScheduleRecord, createWeeklyScheduleRecord,
  resolveRecurringOccurrence, ScheduleId } from '@deepseek-ai/dsh-schedule'
import type { ScheduleTriggerRule } from '../shared/triggers.ts'

function ruleRecord(id: string, name: string, rule: ScheduleTriggerRule, now: number) {
  const identity = ScheduleId(id)
  const timeZone = rule.timezone
  switch (rule.kind) {
    case 'every': {
      new Intl.DateTimeFormat('en', { timeZone })
      return createEveryScheduleRecord(identity, name, rule.intervalSeconds ?? 0, now, name)
    }
    case 'daily': return createDailyScheduleRecord(identity, name, { time: (rule.timeOfDay ?? '') + ':00', time_zone: timeZone }, now, name)
    case 'weekly': return createWeeklyScheduleRecord(identity, name, {
      time: (rule.timeOfDay ?? '') + ':00', time_zone: timeZone, weekdays: rule.weekdays?.map(day => day === 0 ? 7 : day) ?? [],
    }, now, name)
    case 'cron': return createCronScheduleRecord(identity, name, { expression: rule.cron ?? '', time_zone: timeZone }, now, name)
  }
}

/**
 * Validate a workflow rule and calculate its first future occurrence.
 * @param id - persistent trigger id.
 * @param name - display name.
 * @param rule - operator-supplied rule.
 * @param now - time at which the rule is accepted.
 * @returns normalized rule and first scheduled time in UTC.
 */
export function initializeSchedule(id: string, name: string, rule: ScheduleTriggerRule, now: number) {
  try {
    const record = ruleRecord(id, name, rule, now)
    const base = { timezone: 'timeZone' in record ? record.timeZone : new Intl.DateTimeFormat('en', { timeZone: rule.timezone })
      .resolvedOptions().timeZone }
    switch (record.kind) {
      case 'every': return { rule: { kind: 'every', ...base, intervalSeconds: record.everySeconds } satisfies ScheduleTriggerRule,
        nextRunAt: record.scheduledAt }
      case 'daily': return { rule: { kind: 'daily', ...base, timeOfDay: record.time.slice(0, 5) } satisfies ScheduleTriggerRule,
        nextRunAt: record.scheduledAt }
      case 'weekly': return { rule: { kind: 'weekly', ...base, timeOfDay: record.time.slice(0, 5),
        weekdays: record.weekdays.map(day => day % 7).sort((a, b) => a - b) } satisfies ScheduleTriggerRule, nextRunAt: record.scheduledAt }
      case 'cron': return { rule: { kind: 'cron', ...base, cron: record.expression } satisfies ScheduleTriggerRule,
        nextRunAt: record.scheduledAt }
    }
  } catch {
    throw new Error('WORKFLOW_TRIGGER_SCHEDULE_INVALID')
  }
}

/**
 * Advance a committed schedule across any missed occurrences.
 * @param id - persistent trigger id.
 * @param name - display name.
 * @param rule - admitted workflow rule.
 * @param scheduledAt - earliest unaccepted occurrence recorded before the wakeup.
 * @param now - wall clock at the wakeup.
 * @returns the latest due occurrence and next future time, as supplied by the scheduler.
 */
export function advanceSchedule(id: string, name: string, rule: ScheduleTriggerRule, scheduledAt: string, now: number) {
  const record = ruleRecord(id, name, rule, Date.parse(scheduledAt) - 1)
  return resolveRecurringOccurrence({ ...record, scheduledAt }, now)
}
