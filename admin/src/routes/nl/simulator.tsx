import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'

import { uploadFile } from '../../api/cms'
import { getArticle, saveArticle, type Article } from '../../api/nl'
import { CmsPageHeader } from '../../components/cms/CmsPageHeader'
import { INTENT_EVENT } from '../../components/ui/CommandPalette'
import { useUndoToast } from '../../store/undo'

/**
 * 可视化模拟器（H5 实时预览与可视化编辑）：
 * - 左侧手机/平板/桌面视口内实时运行南岭禅寺 H5 微官网（/H5/?edit=1），
 *   可直接体验法讯文章内嵌报名、候补排队、自助核销签到及过期自动隐藏；
 * - 点选 H5 里的橙色虚线框元素 → 右侧属性面板立即展开字段编辑 → ⌘S 保存并刷新预览，
 *   并支持 6 秒内一键「撤销修改 (⌘Z)」回滚到上一个版本。
 */
export const Route = createFileRoute('/nl/simulator')({ component: SimulatorPage })

const H5_BASE = '/H5/'
const MSG = 'nl-h5-edit'

type Selection = {
  kind: string
  id: string
  field: string
  label: string
  route: string
}

const MEDIA_FIELDS = new Set([
  'cover',
  'gallery',
  'video',
  'poster',
  'featured_image',
  'videoPoster',
])

const ROUTES = [
  { hash: '#/home', label: '首页' },
  { hash: '#/news', label: '法讯' },
  { hash: '#/list/nl_event', label: '法会与报名' },
  { hash: '#/hall', label: '殿堂' },
  { hash: '#/me', label: '客堂签到' },
] as const

const DEVICES = [
  { key: 'phone', label: '手机', shortcut: '1', width: 390, height: 780 },
  { key: 'tablet', label: '平板', shortcut: '2', width: 768, height: 860 },
  { key: 'desktop', label: '桌面', shortcut: '3', width: 1080, height: 860 },
] as const

type DeviceKey = (typeof DEVICES)[number]['key']

function isMediaField(field: string) {
  if (MEDIA_FIELDS.has(field)) return true
  return /image|img|pic|photo|thumb|封面|图片/i.test(field)
}

function buildSavePayload(article: Article, field: string, value: string): Record<string, unknown> {
  const payload = { ...(article as unknown as Record<string, unknown>) }
  delete payload._articleId
  delete payload.id
  delete payload.ext
  delete payload.categories
  delete payload.relations
  payload[field] = value
  return payload
}

function SimulatorPage() {
  const navigate = useNavigate()
  const pushToast = useUndoToast((s) => s.push)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [device, setDevice] = useState<DeviceKey>('phone')
  const [route, setRoute] = useState<string>('#/home')
  const [selection, setSelection] = useState<Selection | null>(null)
  const [article, setArticle] = useState<Article | null>(null)
  const [originalValue, setOriginalValue] = useState('')
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [ready, setReady] = useState(false)

  const activeDevice = DEVICES.find((d) => d.key === device) ?? DEVICES[0]
  const iframeSrc = `${H5_BASE}?edit=1`

  const postToFrame = useCallback((data: Record<string, unknown>) => {
    frameRef.current?.contentWindow?.postMessage({ source: 'nl-simulator', ...data }, '*')
  }, [])

  const navigateRoute = useCallback(
    (hash: string) => {
      setRoute(hash)
      setSelection(null)
      postToFrame({ type: 'route', route: hash })
    },
    [postToFrame],
  )

  const clearSelection = useCallback(() => {
    setSelection(null)
    setArticle(null)
    setErrorMsg('')
    postToFrame({ type: 'clear' })
  }, [postToFrame])

  // 监听全局指令面板（⌘K）上下文指令
  useEffect(() => {
    const onIntent = (e: Event) => {
      const { intent, payload } = (e as CustomEvent<{ intent: string; payload?: Record<string, unknown> }>).detail || {}
      if (intent === 'sim:device' && typeof payload?.device === 'string') {
        setDevice(payload.device as DeviceKey)
      } else if (intent === 'sim:route' && typeof payload?.route === 'string') {
        navigateRoute(payload.route)
      }
    }
    window.addEventListener(INTENT_EVENT, onIntent)
    return () => window.removeEventListener(INTENT_EVENT, onIntent)
  }, [navigateRoute])

  // 收到 H5 的 postMessage 事件
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const d = e.data
      if (!d || d.source !== MSG) return
      if (d.type === 'ready') {
        setReady(true)
        postToFrame({ type: 'route', route })
        return
      }
      if (d.type !== 'select') return
      const sel: Selection = {
        kind: String(d.kind || ''),
        id: String(d.id || ''),
        field: String(d.field || ''),
        label: String(d.label || ''),
        route: String(d.route || '#/home'),
      }
      if (!sel.kind || !sel.id || !sel.field) return
      setSelection(sel)
      setErrorMsg('')
      setArticle(null)
      setDraft('')
      setOriginalValue('')
      setLoading(true)
      getArticle(sel.kind, sel.id)
        .then((a) => {
          setArticle(a)
          const raw = (a as unknown as Record<string, unknown>)[sel.field]
          const strVal = raw == null ? '' : typeof raw === 'string' ? raw : JSON.stringify(raw)
          setDraft(strVal)
          setOriginalValue(strVal)
        })
        .catch((err: unknown) => {
          setErrorMsg(`读取详情失败：${err instanceof Error ? err.message : String(err)}`)
        })
        .finally(() => setLoading(false))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [postToFrame, route])

  const save = useCallback(async () => {
    if (!selection || !article) return
    const prevValue = originalValue
    const nextValue = draft
    const snapSelection = selection
    const snapArticle = article

    setSaving(true)
    setErrorMsg('')
    try {
      await saveArticle(snapSelection.kind, snapSelection.id, buildSavePayload(snapArticle, snapSelection.field, nextValue))
      setOriginalValue(nextValue)
      setArticle({ ...snapArticle, [snapSelection.field]: nextValue } as Article)
      postToFrame({ type: 'reload' })

      pushToast({
        tone: 'success',
        message: `已保存 H5 字段「${snapSelection.label || snapSelection.field}」`,
        detail: 'H5 预览已实时刷新，6 秒内可按 ⌘Z 撤销本次修改',
        onUndo: async () => {
          await saveArticle(
            snapSelection.kind,
            snapSelection.id,
            buildSavePayload(snapArticle, snapSelection.field, prevValue),
          )
          setDraft(prevValue)
          setOriginalValue(prevValue)
          postToFrame({ type: 'reload' })
        },
      })
    } catch (err) {
      setErrorMsg(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSaving(false)
    }
  }, [selection, article, originalValue, draft, postToFrame, pushToast])

  // 键盘优先：1/2/3 切换设备 · ⌘S 保存 · Esc 取消选中
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && selection && article) {
        e.preventDefault()
        void save()
        return
      }
      if (e.key === 'Escape' && selection) {
        e.preventDefault()
        clearSelection()
        return
      }
      const target = e.target as HTMLElement | null
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === '1') setDevice('phone')
      else if (e.key === '2') setDevice('tablet')
      else if (e.key === '3') setDevice('desktop')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selection, article, save, clearSelection])

  const onUpload = useCallback(
    async (files: FileList | null) => {
      if (!files || !files.length || !selection) return
      setSaving(true)
      setErrorMsg('')
      try {
        const urls: string[] = []
        for (const f of Array.from(files)) {
          const up = await uploadFile(f)
          urls.push(up.url)
        }
        if (selection.field === 'gallery') setDraft(JSON.stringify(urls))
        else setDraft(urls[0] || '')
        pushToast({ tone: 'neutral', message: '图片已上传，点「保存并刷新 H5」或按 ⌘S 生效' })
      } catch (err) {
        setErrorMsg(`上传失败：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        setSaving(false)
      }
    },
    [selection, pushToast],
  )

  const media = selection ? isMediaField(selection.field) : false
  const dirty = selection !== null && draft !== originalValue

  return (
    <div className="p-1 md:p-2">
      <CmsPageHeader
        title="可视化模拟器 · H5 预览"
        desc="在左侧设备视口中实时运行南岭禅寺 H5；点选虚线高亮文字直接编辑，也可直接体验文章内嵌报名、候补与签到。"
        actions={
          <div className="flex items-center gap-2">
            <a
              href="/merit/"
              className="rounded-[3px] border border-[#C99B62] bg-[#FAF1E2] px-3 py-1.5 text-[12.5px] font-medium text-[#9C1228] hover:border-[#9C1228] transition-colors whitespace-nowrap"
            >
              打开「弘法利生 / 点灯祈福」→
            </a>
            <button
              type="button"
              onClick={() => void navigate({ to: '/nl/signups' })}
              className="rounded-[3px] border border-[#DCD3C1] bg-[#FBF8F1] px-3 py-1.5 text-[12.5px] text-[#3C4A41] hover:border-[#1C3A2C] hover:text-[#14201A] transition-colors whitespace-nowrap"
            >
              管理报名与签到
            </button>
            <button
              type="button"
              onClick={() => postToFrame({ type: 'reload' })}
              className="rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 text-[12.5px] text-[#3C4A41] hover:border-[#1C3A2C] transition-colors whitespace-nowrap"
            >
              刷新 H5
            </button>
          </div>
        }
      />

      {/* 顶部控制条：设备尺寸 + H5 路由 + 连接状态 */}
      <div className="mb-4 flex flex-wrap items-center gap-3 text-[12px]">
        <div className="flex items-center gap-1 rounded-[4px] border border-[#DCD3C1] bg-[#F1EBDD] p-1">
          {DEVICES.map((d) => (
            <button
              key={d.key}
              type="button"
              onClick={() => setDevice(d.key)}
              className={`inline-flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 transition-colors whitespace-nowrap ${
                device === d.key
                  ? 'bg-[#FBF8F1] text-[#14201A] font-medium'
                  : 'text-[#3C4A41] hover:text-[#14201A]'
              }`}
            >
              <span>{d.label}</span>
              <kbd className="font-mono text-[10px] text-[#6E7A72]">{d.shortcut}</kbd>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 rounded-[4px] border border-[#DCD3C1] bg-[#F1EBDD] p-1 overflow-x-auto">
          {ROUTES.map((r) => (
            <button
              key={r.hash}
              type="button"
              onClick={() => navigateRoute(r.hash)}
              className={`rounded-[3px] px-2.5 py-1 transition-colors whitespace-nowrap ${
                route === r.hash
                  ? 'bg-[#FBF8F1] text-[#14201A] font-medium'
                  : 'text-[#3C4A41] hover:text-[#14201A]'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>

        <span className={`ml-auto text-[12px] ${ready ? 'text-[#2F6B4F]' : 'text-[#6E7A72]'}`}>
          {ready ? 'H5 预览已连接' : 'H5 加载中…'}
        </span>
      </div>

      {/* 主体：左侧 H5 设备壳 + 右侧属性检查器（空间连续） */}
      <div className="flex gap-5 items-start flex-wrap">
        <div
          className="relative overflow-hidden border border-[#DCD3C1] bg-[#F7F4EF] transition-[width] duration-200"
          style={{
            width: activeDevice.width,
            height: activeDevice.height,
            maxWidth: '100%',
            borderRadius: device === 'phone' ? 24 : 6,
            boxShadow: '0 8px 28px rgba(20,32,26,.09)',
            flex: '0 0 auto',
          }}
        >
          {device === 'phone' && (
            <div className="flex h-[28px] items-center justify-between border-b border-[#E4DACD] bg-[#FBF8F3] px-4 text-[11px] text-[#6E7A72]">
              <span className="font-medium text-[#2B2320]">南岭禅寺 · H5</span>
              <span className="font-mono text-[10.5px]">{route}</span>
            </div>
          )}
          <iframe
            ref={frameRef}
            title="南岭禅寺 H5 可视化模拟器"
            src={iframeSrc}
            style={{
              width: '100%',
              height: device === 'phone' ? 'calc(100% - 28px)' : '100%',
              border: 0,
              display: 'block',
            }}
          />
        </div>

        {/* 右侧属性面板 */}
        <div className="flex-1 min-w-[300px] rounded-[4px] border border-[#DCD3C1] bg-[#FBF8F1] p-5">
          <div className="flex items-center justify-between border-b border-[#E9E2D2] pb-3 mb-4">
            <h2 className="font-serif text-[15px] font-semibold text-[#14201A]">属性面板</h2>
            {selection && (
              <span className="font-mono text-[11px] text-[#6E7A72]">
                {selection.kind} / {selection.field}
              </span>
            )}
          </div>

          {!selection ? (
            <div className="space-y-4 text-[13px] text-[#3C4A41] leading-relaxed">
              <p>
                左侧正在实时运行 <strong className="font-semibold text-[#14201A]">南岭禅寺 H5</strong>：
              </p>
              <div className="space-y-2 text-[12.5px] text-[#6E7A72]">
                <div>1. 点击 H5 中带橙色虚线框的标题或简介，即可在此处直接改字并写回内容库。</div>
                <div>2. 点击 H5 里的「立即报名 / 候补」或打开法讯文章详情，可直接测试文章内嵌报名与候补排队。</div>
                <div>3. 已过「展示截止时间」的报名事项会自动从 H5 与文章中隐藏。</div>
              </div>
              <div className="border-t border-[#E9E2D2] pt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => navigateRoute('#/detail/nl_article/spring_retreat')}
                  className="rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 text-[12px] text-[#1C3A2C] hover:border-[#1C3A2C]"
                >
                  跳至「春季佛七」文章内嵌报名 →
                </button>
                <button
                  type="button"
                  onClick={() => navigateRoute('#/me')}
                  className="rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 text-[12px] text-[#3C4A41] hover:border-[#1C3A2C]"
                >
                  跳至「客堂自助签到」→
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="text-[12px] text-[#6E7A72]">
                正在编辑：<strong className="text-[#14201A] font-medium">{selection.label || selection.field}</strong>
                <span className="mx-1.5 text-[#DCD3C1]">·</span>
                <span className="font-mono">{selection.id}</span>
              </div>

              {loading ? (
                <div className="space-y-2 py-2">
                  <div className="h-4 w-32 animate-pulse rounded bg-[#EDE6D6]" />
                  <div className="h-24 w-full animate-pulse rounded bg-[#F1EBDD]" />
                </div>
              ) : media ? (
                <div className="space-y-2.5">
                  {draft && !selection.field.includes('video') && (
                    <img
                      src={draft}
                      alt="当前图片"
                      referrerPolicy="no-referrer"
                      className="max-h-[180px] max-w-full rounded-[3px] border border-[#E9E2D2]"
                    />
                  )}
                  <input
                    type="file"
                    accept={selection.field.includes('video') ? 'video/*' : 'image/*'}
                    multiple={selection.field === 'gallery'}
                    onChange={(e) => void onUpload(e.target.files)}
                    className="text-[12px]"
                  />
                  <div className="text-[11.5px] text-[#6E7A72]">
                    上传走后台 /api/upload，点击保存后写入内容库并刷新 H5
                  </div>
                </div>
              ) : (
                <div>
                  <label htmlFor="sim-field-input" className="sr-only">
                    编辑字段内容
                  </label>
                  <textarea
                    id="sim-field-input"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    rows={selection.field === 'content' ? 10 : 4}
                    className="w-full rounded-[3px] border border-[#DCD3C1] bg-white p-3 text-[13px] leading-relaxed focus:border-[#1C3A2C] focus:outline-none"
                  />
                </div>
              )}

              {errorMsg && (
                <div role="alert" className="rounded-[3px] border border-[#B4472F]/35 bg-[#F6E6E0] px-3 py-2 text-[12px] text-[#B4472F]">
                  {errorMsg}
                </div>
              )}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={saving || loading || !dirty}
                  onClick={() => void save()}
                  className="inline-flex items-center gap-1.5 rounded-[3px] bg-[#1C3A2C] px-4 py-1.5 text-[12.5px] font-medium text-[#F7F3EA] hover:bg-[#14291F] disabled:opacity-45"
                >
                  <span>{saving ? '保存中…' : '保存并刷新 H5'}</span>
                  <kbd className="font-mono text-[10px] opacity-75">⌘S</kbd>
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="rounded-[3px] border border-[#DCD3C1] bg-white px-3 py-1.5 text-[12.5px] text-[#3C4A41] hover:bg-[#F1EBDD]"
                >
                  取消选中
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
