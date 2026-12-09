import { create } from 'zustand'

export type ToastTone = 'neutral' | 'success' | 'warn' | 'error'

export interface UndoToastItem {
  id: string
  message: string
  detail?: string
  tone: ToastTone
  durationMs: number
  createdAt: number
  undoLabel?: string
  onUndo?: () => void | Promise<void>
  onCommit?: () => void | Promise<void>
}

interface UndoToastState {
  items: UndoToastItem[]
  push: (item: Omit<UndoToastItem, 'id' | 'createdAt' | 'durationMs' | 'tone'> & {
    tone?: ToastTone
    durationMs?: number
  }) => string
  dismiss: (id: string, runCommit?: boolean) => void
  triggerUndo: (id: string) => void
  triggerLatestUndo: () => boolean
}

const timers = new Map<string, ReturnType<typeof setTimeout>>()

export const useUndoToast = create<UndoToastState>((set, get) => ({
  items: [],

  push: (input) => {
    const id = `ut_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    const durationMs = input.durationMs ?? (input.onUndo ? 6000 : 3200)
    const entry: UndoToastItem = {
      id,
      message: input.message,
      detail: input.detail,
      tone: input.tone ?? 'neutral',
      durationMs,
      createdAt: Date.now(),
      undoLabel: input.undoLabel ?? '撤销',
      onUndo: input.onUndo,
      onCommit: input.onCommit,
    }

    set((s) => ({ items: [...s.items.slice(-2), entry] }))

    const timer = setTimeout(() => {
      get().dismiss(id, true)
    }, durationMs)
    timers.set(id, timer)

    return id
  },

  dismiss: (id, runCommit = false) => {
    const timer = timers.get(id)
    if (timer) {
      clearTimeout(timer)
      timers.delete(id)
    }
    const target = get().items.find((i) => i.id === id)
    set((s) => ({ items: s.items.filter((i) => i.id !== id) }))
    if (runCommit && target?.onCommit) {
      void target.onCommit()
    }
  },

  triggerUndo: (id) => {
    const timer = timers.get(id)
    if (timer) {
      clearTimeout(timer)
      timers.delete(id)
    }
    const target = get().items.find((i) => i.id === id)
    set((s) => ({ items: s.items.filter((i) => i.id !== id) }))
    if (target?.onUndo) {
      void target.onUndo()
    }
  },

  triggerLatestUndo: () => {
    const items = get().items
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i].onUndo) {
        get().triggerUndo(items[i].id)
        return true
      }
    }
    return false
  },
}))
