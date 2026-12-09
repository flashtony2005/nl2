import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useUndoToast } from '../../store/undo'

/**
 * 全局「撤销优于确认」提示栈。
 * - 位于视口右下角，采用纸本墨色高对比卡片，不遮挡操作区；
 * - 当存在可撤销动作时，支持 ⌘Z / Ctrl+Z 一键撤销（输入框聚焦时自动避让）；
 * - 带轻量时间进度线，清晰传达剩余可撤销窗口。
 */
export function UndoToastHost() {
  const items = useUndoToast((s) => s.items)
  const triggerUndo = useUndoToast((s) => s.triggerUndo)
  const dismiss = useUndoToast((s) => s.dismiss)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (inInput) return
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        const didUndo = useUndoToast.getState().triggerLatestUndo()
        if (didUndo) e.preventDefault()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  if (items.length === 0) return null

  return createPortal(
    <div
      role="region"
      aria-label="操作反馈与撤销"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-[95] flex flex-col gap-2 max-w-[380px] w-[calc(100vw-2.5rem)] pointer-events-none"
    >
      {items.map((item) => {
        const accentColor =
          item.tone === 'error'
            ? '#B4472F'
            : item.tone === 'warn'
              ? '#9C6B1F'
              : item.tone === 'success'
                ? '#2F6B4F'
                : '#1C3A2C'
        return (
          <div
            key={item.id}
            className="pointer-events-auto relative overflow-hidden rounded-[4px] border border-[#2C3A32] bg-[#14201A] text-[#F7F3EA] px-4 py-3 shadow-lg transition-all duration-150"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium leading-snug">{item.message}</div>
                {item.detail && (
                  <div className="mt-0.5 text-[11.5px] text-[#C8C3B8] leading-snug">{item.detail}</div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {item.onUndo && (
                  <button
                    type="button"
                    onClick={() => triggerUndo(item.id)}
                    className="inline-flex items-center gap-1.5 rounded-[3px] border border-[#E7DFCD]/35 bg-[#F7F3EA] px-2.5 py-1 text-[12px] font-medium text-[#14201A] hover:bg-[#EDE6D6] transition-colors whitespace-nowrap"
                  >
                    <span>{item.undoLabel ?? '撤销'}</span>
                    <kbd className="font-mono text-[10px] opacity-70">⌘Z</kbd>
                  </button>
                )}
                <button
                  type="button"
                  aria-label="关闭提示"
                  onClick={() => dismiss(item.id, true)}
                  className="text-[#9BA49D] hover:text-[#F7F3EA] px-1 text-[14px] leading-none"
                >
                  ×
                </button>
              </div>
            </div>
            <div
              className="absolute bottom-0 left-0 h-[2px] opacity-80"
              style={{
                background: accentColor,
                width: '100%',
                animation: `undo-shrink ${item.durationMs}ms linear forwards`,
                transformOrigin: 'left center',
              }}
            />
          </div>
        )
      })}
      <style>{`@keyframes undo-shrink { from { transform: scaleX(1); } to { transform: scaleX(0); } }`}</style>
    </div>,
    document.body,
  )
}
