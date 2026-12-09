import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@heroui/react'

import { uploadFile } from '../../api/cms'
import { getArticle, saveArticle, type Article } from '../../api/nl'
import { CmsPageHeader } from '../../components/cms/CmsPageHeader'

/**
 * 可视化模拟器：iframe 套 /H5/?edit=1，点选页面元素 → 右侧属性面板 → 回写 cms.db。
 *
 * 协议：H5 edit.js 通过 postMessage 发 { source:'nl-h5-edit', type:'select',
 * kind, id, field, label, route }；本页收到后 getArticle 拉全量，改单字段再
 * saveArticle 整对象回写（避免丢 ext / category / 关联），成功后通知 iframe reload。
 *
 * 字段类型：cover/gallery/video/poster 视作媒体（走后台上传），其余视作文本/富文本。
 *
 * 2026-12-08 H5 重写后：路由换成 首页 / 法讯 / 法会列表 / 殿堂 / 客堂；
 * 旧的「轮播批量上传」与「跳转 URL」面板已移除 —— 它们绑在已下线的 slotType/link
 * 字段上（home_slot 现在只有 homeSlot 一个字段，且写接口不落该列）。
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
  { hash: '#/list/nl_event', label: '法会列表' },
  { hash: '#/hall', label: '殿堂' },
  { hash: '#/me', label: '客堂' },
] as const

const DEVICES = [
  { key: 'phone', label: '手机', width: 390, height: 780 },
  { key: 'tablet', label: '平板', width: 768, height: 900 },
  { key: 'desktop', label: '桌面', width: 1180, height: 900 },
] as const

type DeviceKey = (typeof DEVICES)[number]['key']

function isMediaField(field: string) {
  if (MEDIA_FIELDS.has(field)) return true
  return /image|img|pic|photo|thumb|封面|图片/i.test(field)
}

function SimulatorPage() {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [device, setDevice] = useState<DeviceKey>('phone')
  const [route, setRoute] = useState<string>('#/home')
  const [selection, setSelection] = useState<Selection | null>(null)
  const [article, setArticle] = useState<Article | null>(null)
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [ready, setReady] = useState(false)

  const activeDevice = DEVICES.find((d) => d.key === device) ?? DEVICES[0]

  const iframeSrc = `${H5_BASE}?edit=1`

  const postToFrame = useCallback((data: Record<string, unknown>) => {
    frameRef.current?.contentWindow?.postMessage({ source: 'nl-simulator', ...data }, '*')
  }, [])

  const navigateRoute = useCallback((hash: string) => {
    setRoute(hash)
    setSelection(null)
    postToFrame({ type: 'route', route: hash })
  }, [postToFrame])

  // 收到 H5 的编辑事件
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const d = e.data
      if (!d || d.source !== MSG) return
      if (d.type === 'ready') {
        setReady(true)
        // iframe 首次加载后同步当前路由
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
      setMsg('')
      setArticle(null)
      setDraft('')
      setLoading(true)
      getArticle(sel.kind, sel.id)
        .then((a) => {
          setArticle(a)
          const raw = (a as unknown as Record<string, unknown>)[sel.field]
          setDraft(raw == null ? '' : typeof raw === 'string' ? raw : JSON.stringify(raw))
        })
        .catch((err: unknown) => {
          setMsg(`读取详情失败：${err instanceof Error ? err.message : String(err)}`)
        })
        .finally(() => setLoading(false))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [postToFrame, route])

  const save = useCallback(async () => {
    if (!selection || !article) return
    setSaving(true)
    setMsg('')
    try {
      // 整对象回写，只改当前字段；剔除只读/派生键，交由后端重新归位。
      const payload = { ...(article as unknown as Record<string, unknown>) }
      delete payload._articleId
      delete payload.id
      delete payload.ext
      delete payload.categories
      delete payload.relations
      payload[selection.field] = draft
      await saveArticle(selection.kind, selection.id, payload)
      setMsg('已保存，正在刷新预览…')
      postToFrame({ type: 'reload' })
    } catch (err) {
      setMsg(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSaving(false)
    }
  }, [selection, article, draft, postToFrame])

  const onUpload = useCallback(async (files: FileList | null) => {
    if (!files || !files.length || !selection) return
    setSaving(true)
    setMsg('')
    try {
      const urls: string[] = []
      for (const f of Array.from(files)) {
        const up = await uploadFile(f)
        urls.push(up.url)
      }
      // 图片字段单值替换；gallery 走多选，存成 JSON 字符串供后端解析
      if (selection.field === 'gallery') setDraft(JSON.stringify(urls))
      else setDraft(urls[0] || '')
      setMsg('已上传，点「保存」写入数据库')
    } catch (err) {
      setMsg(`上传失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSaving(false)
    }
  }, [selection])

  const media = selection ? isMediaField(selection.field) : false

  return (
    <div className="p-1 md:p-2">
      <CmsPageHeader
        title="可视化模拟器"
        desc="在手机外壳里点选图片或文字，右侧直接改，保存即写入 cms.db"
      />

      <div className="flex items-center gap-2 mb-3 flex-wrap text-[12px]">
        <span className="text-gray-500">设备</span>
        {DEVICES.map((d) => (
          <button
            key={d.key}
            type="button"
            onClick={() => setDevice(d.key)}
            className={`px-2.5 py-1 border ${
              device === d.key ? 'border-os-text-primary bg-os-surface' : 'border-os-border'
            }`}
          >
            {d.label}
          </button>
        ))}
        <span className="ml-3 text-gray-500">页面</span>
        {ROUTES.map((r) => (
          <button
            key={r.hash}
            type="button"
            onClick={() => navigateRoute(r.hash)}
            className={`px-2.5 py-1 border ${
              route === r.hash ? 'border-os-text-primary bg-os-surface' : 'border-os-border'
            }`}
          >
            {r.label}
          </button>
        ))}
        <Button size="sm" variant="ghost" onPress={() => navigateRoute('#/home')}>
          重置
        </Button>
        <span className={`ml-auto ${ready ? 'text-green-700' : 'text-gray-400'}`}>
          {ready ? '预览已连接' : '预览加载中…'}
        </span>
      </div>

      <div className="flex gap-4 items-start flex-wrap">
        {/* 手机外壳 */}
        <div
          className="relative border border-os-border bg-white overflow-hidden"
          style={{
            width: activeDevice.width,
            height: activeDevice.height,
            maxWidth: '100%',
            borderRadius: device === 'phone' ? 28 : 8,
            boxShadow: '0 8px 32px rgba(0,0,0,.12)',
            flex: '0 0 auto',
          }}
        >
          {device === 'phone' && (
            <div
              style={{
                position: 'absolute', top: 0, left: 0, right: 0, height: 24,
                background: '#fff', zIndex: 40, borderBottom: '1px solid #eee',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 11, color: '#999',
              }}
            >
              南岭禅寺 · 小程序预览
            </div>
          )}
          <iframe
            ref={frameRef}
            title="H5 小程序模拟器"
            src={iframeSrc}
            style={{
              width: '100%',
              height: '100%',
              border: 0,
              paddingTop: device === 'phone' ? 24 : 0,
              display: 'block',
            }}
          />
        </div>

        {/* 属性面板 */}
        <div className="flex-1 min-w-[280px] border border-os-border p-4 bg-white">
          <div className="text-[13px] font-medium mb-3">属性面板</div>
          {!selection && (
            <div className="text-[12.5px] text-gray-500 leading-relaxed">
              点左侧预览里的<span className="text-orange-600">橙色虚线框</span>元素，
              这里会显示对应字段，改完保存即可写回数据库。
              <div className="mt-3 text-[11.5px] text-gray-400">
                支持：首页主视觉 / 要闻 / 殿堂 / 教观行门法脉 / 经论 / 福田，
                以及法讯、殿堂、客堂等列表与详情页的标题、封面、简介、正文。
              </div>
            </div>
          )}

          {selection && (
            <div className="space-y-3">
              <div className="text-[11.5px] text-gray-400">
                {selection.kind} / {selection.id} · {selection.label}
              </div>
              <div>
                <div className="text-[12px] mb-1">字段：{selection.field}</div>
                {loading && <div className="text-[12px] text-gray-500">读取中…</div>}
                {!loading && media && (
                  <div className="space-y-2">
                    {draft && !selection.field.includes('video') && (
                      <img
                        src={draft.startsWith('/uploads/') ? draft : draft}
                        alt="当前图片"
                        style={{ maxWidth: '100%', maxHeight: 160, border: '1px solid #eee' }}
                      />
                    )}
                    <input
                      type="file"
                      accept={selection.field.includes('video') ? 'video/*' : 'image/*'}
                      multiple={selection.field === 'gallery'}
                      onChange={(e) => void onUpload(e.target.files)}
                      className="text-[12px]"
                    />
                    <div className="text-[11px] text-gray-400">
                      上传走后台 /api/upload，写入前需点保存
                    </div>
                  </div>
                )}
                {!loading && !media && (
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    rows={selection.field === 'content' ? 10 : 4}
                    className="w-full border border-os-border p-2 text-[12.5px] font-mono"
                  />
                )}

              </div>

              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  className="at-btn-primary"
                  isDisabled={saving}
                  onPress={() => void save()}
                >
                  {saving ? '处理中…' : '保存并刷新预览'}
                </Button>
                <Button size="sm" variant="ghost" onPress={() => postToFrame({ type: 'clear' })}>
                  取消选中
                </Button>
              </div>

              {msg && <div className="text-[12px] text-orange-700">{msg}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
