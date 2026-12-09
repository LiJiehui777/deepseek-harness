/** Native-input variable suggestions with an input-owned caret and a shared menu surface. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type CompositionEvent, type CSSProperties,
  type FocusEvent, type KeyboardEvent, type RefObject, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { MenuSurface, observeComposition, useDismissOnOutsidePointer } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkbenchKey } from './locales.ts'
import { findSlashTrigger, rankVariableGroups, type SlashTrigger, type VariableExpectedType,
  type VariableGroup, type WorkflowVariable } from './variable-tokens.ts'
import { VariableChoice } from './VariablePicker.tsx'
import css from './NodeInspector.module.css'

type Translator = Translate<WorkbenchKey>
type NativeInput = HTMLInputElement | HTMLTextAreaElement

function place(anchor: HTMLElement): CSSProperties {
  const box = anchor.getBoundingClientRect()
  const viewport = window.visualViewport
  const x = viewport?.offsetLeft ?? 0
  const y = viewport?.offsetTop ?? 0
  const width = viewport?.width ?? window.innerWidth
  const height = viewport?.height ?? window.innerHeight
  const inset = 12
  const gap = 4
  const above = box.top - gap - y - inset
  const below = y + height - inset - box.bottom - gap
  const flip = below < 180 && above > below
  const cardWidth = Math.max(1, Math.min(Math.max(box.width, 240), 340, width - inset * 2))
  return {
    width: cardWidth,
    left: Math.max(x + inset, Math.min(box.left, x + width - inset - cardWidth)),
    top: flip ? box.top - gap : box.bottom + gap,
    maxHeight: Math.max(0, Math.min(260, flip ? above : below)),
    transform: flip ? 'translateY(-100%)' : undefined,
  }
}

/**
 * Present a listbox outside the inspector's clipped scroll container.
 * @param props - input anchor, filtered variables, active option and selection handlers.
 * @returns a portal that leaves keyboard focus on the text field.
 */
export function SlashVariablePopover({ anchor, surface, id, groups, active, t, highlight, pick }: {
  anchor: RefObject<HTMLElement | null>
  surface: RefObject<HTMLDivElement | null>
  id: string
  groups: readonly VariableGroup[]
  active: number
  t: Translator
  highlight: (index: number) => void
  pick: (field: WorkflowVariable) => void
}) {
  const [position, setPosition] = useState<CSSProperties>()
  const fields = groups.flatMap(group => group.fields)
  useLayoutEffect(() => {
    const update = (): void => {
      const element = anchor.current
      if (element) setPosition(place(element))
    }
    const viewport = window.visualViewport
    update()
    window.addEventListener('resize', update)
    document.addEventListener('scroll', update, true)
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    if (anchor.current) observer?.observe(anchor.current)
    return () => {
      window.removeEventListener('resize', update)
      document.removeEventListener('scroll', update, true)
      viewport?.removeEventListener('resize', update)
      viewport?.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [anchor])
  useEffect(() => {
    if (active < 0) return
    const list = document.getElementById(id)
    const row = document.getElementById(id + '-' + String(active))
    if (!list || !row) return
    const viewport = list.getBoundingClientRect()
    const box = row.getBoundingClientRect()
    if (box.top < viewport.top) list.scrollTop -= viewport.top - box.top
    else if (box.bottom > viewport.bottom) list.scrollTop += box.bottom - viewport.bottom
  }, [id, active, position])
  if (!position) return null
  return createPortal(<MenuSurface compact className={css.slashMenu} style={position} ref={surface}>
    <div role="listbox" id={id} aria-label={t('variableSuggestions')} className={css.slashList}>
      {groups.map(group => <div role="group" key={group.key} aria-label={group.name}>
        <div className={css.slashGroupLabel} aria-hidden>{group.name}</div>
        {group.fields.map((field) => {
          const index = fields.indexOf(field)
          return <div role="option" id={id + '-' + String(index)} key={field.expression} aria-selected={index === active}
            className={css.slashOption} onPointerMove={(event) => { if (event.pointerType === 'mouse') highlight(index) }}
            onMouseDown={(event) => { event.preventDefault() }}
            onClick={() => { pick(field) }}>
            <VariableChoice field={field} t={t} />
          </div>
        })}
      </div>)}
    </div>
    {groups.length === 0 && <p className={css.slashEmpty} role="status">{t('variableNoMatches')}</p>}
  </MenuSurface>, document.body)
}

interface SlashOptions {
  groups: readonly VariableGroup[]
  expectedType?: VariableExpectedType | undefined
  /** Limit the transient query to a whole-value editor when necessary. */
  accepts?: ((text: string, range: SlashTrigger) => boolean) | undefined
  t: Translator
  /** Discard any transient query value when suggestions are dismissed or the editor loses focus. */
  onDismiss?: (() => void) | undefined
  /** Apply the chosen field and return the new caret if the native editor remains visible. */
  onPick: (field: WorkflowVariable, text: string, range: SlashTrigger) => number | undefined
}

/**
 * Connect slash suggestions to a controlled input or textarea.
 * @param options - variable catalog and owner callback that applies the selection.
 * @returns wrapper ref, native input handlers, change observer, and optional portaled listbox.
 */
export function useSlashVariables({ groups, expectedType, accepts, t, onDismiss, onPick }: SlashOptions) {
  const id = useId()
  const anchor = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const input = useRef<NativeInput | null>(null)
  const composition = useRef<ReturnType<typeof observeComposition> | null>(null)
  const composing = useRef(false)
  const [trigger, setTrigger] = useState<SlashTrigger>()
  const [active, setActive] = useState(0)
  const available = groups.some(group => group.fields.length > 0)
  const open = available && trigger !== undefined
  const ranked = open ? rankVariableGroups(groups, trigger.query, expectedType) : []
  const choices = ranked.flatMap(group => group.fields)
  const index = choices.length ? Math.min(active, choices.length - 1) : -1

  function dismiss(): void {
    setTrigger(undefined)
    onDismiss?.()
  }

  useDismissOnOutsidePointer(anchor, open, (shown) => { if (!shown) dismiss() }, surface)
  useEffect(() => () => { composition.current?.dispose() }, [])

  function rangeOf(element: NativeInput): SlashTrigger | undefined {
    if (!available || element.selectionStart === null
      || element.selectionStart !== element.selectionEnd) return undefined
    const range = findSlashTrigger(element.value, element.selectionStart)
    return range && (accepts?.(element.value, range) ?? true) ? range : undefined
  }

  function track(element: NativeInput, composingInput = false): boolean {
    input.current = element
    const range = rangeOf(element)
    const nextTrigger = composingInput || composing.current ? undefined : range
    if (nextTrigger?.start !== trigger?.start || nextTrigger?.end !== trigger?.end || nextTrigger?.query !== trigger?.query) setActive(0)
    setTrigger(nextTrigger)
    return range !== undefined
  }

  function pick(field: WorkflowVariable): void {
    const element = input.current
    if (!element || composing.current) return
    const range = rangeOf(element)
    if (!range || range.start !== trigger?.start || range.end !== trigger.end || range.query !== trigger.query) return
    const caret = onPick(field, element.value, range)
    setTrigger(undefined)
    if (caret === undefined) return
    requestAnimationFrame(() => {
      if (element.isConnected && element.ownerDocument.activeElement === element) element.setSelectionRange(caret, caret)
    })
  }

  const onKeyDown = (event: KeyboardEvent<NativeInput>): void => {
    if (composition.current?.guards(event.nativeEvent) || composing.current || event.nativeEvent.isComposing
      || !open || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    } else if (choices.length && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      const direction = event.key === 'ArrowUp' ? -1 : 1
      setActive((index + direction + choices.length) % choices.length)
    } else if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && choices[index]) {
      event.preventDefault()
      if (!event.repeat) pick(choices[index])
    }
  }

  return {
    anchor,
    inputProps: {
      'aria-expanded': open,
      'aria-haspopup': open ? 'listbox' as const : undefined,
      'aria-autocomplete': available ? 'list' as const : undefined,
      'aria-controls': open ? id : undefined,
      'aria-activedescendant': index < 0 ? undefined : id + '-' + String(index),
      onFocus: (event: FocusEvent<NativeInput>) => {
        input.current = event.currentTarget
        composition.current?.dispose()
        composition.current = observeComposition(event.currentTarget.ownerDocument)
      },
      onBlur: () => {
        dismiss()
        composing.current = false
        composition.current?.dispose()
        composition.current = null
      },
      onCompositionStart: () => { composing.current = true; setTrigger(undefined) },
      onCompositionEnd: (event: CompositionEvent<NativeInput>) => {
        composing.current = false
        track(event.currentTarget)
      },
      onSelect: (event: SyntheticEvent<NativeInput>) => {
        if (open && !event.nativeEvent.defaultPrevented && !track(event.currentTarget)) onDismiss?.()
      },
      onKeyDown,
    },
    onChange: (event: ChangeEvent<NativeInput>): boolean => track(event.currentTarget,
      'isComposing' in event.nativeEvent && event.nativeEvent.isComposing === true),
    popover: open ? <SlashVariablePopover anchor={anchor} surface={surface} id={id} groups={ranked} active={index}
      t={t} highlight={setActive} pick={pick} /> : null,
  }
}
