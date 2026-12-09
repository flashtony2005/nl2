import { createFileRoute } from '@tanstack/react-router'
import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@heroui/react'

import { uploadFile } from '../../api/cms'
import {
  extractPipeline,
  fetchSchema,
  saveArticle,
  type FieldDef,
  type PipelineCandidate,
} from '../../api/nl'
import { CmsPageHeader } from '../../components/cms/CmsPageHeader'

/**
 * 内容发布流水线：素材 → 候选 → 确认 → 发布。
 *
 * 边界很明确：机器做搬运（标签、日期、价格、图片上传与分发），
 * 人做判断（哪些候选可信、哪张图是封面、是否真的可以发布）。
 * 最后一步调的是既有 saveArticle，不新开写入通道 —— 校验、事务、
 * 附件整组替换的规则与原编辑器完全一致。
 */
function PipelinePage() {
  const schema = useQuery({ queryKey: ['nl-schema'], queryFn: fetchSchema })
  const kinds = useMemo(
    () => (schema.data?.kinds ?? []).filter((k) => k.fields.length > 0),
    [schema.data],
  )

  const [kind, setKind] = useState('')
  const [raw, setRaw] = useState('')
  const [source, setSource] = useState<'text' | 'html'>('text')
  const [candidates, setCandidates] = useState<PipelineCandidate[]>([])
  const [leftover, setLeftover] = useState<string[]>([])
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const [images, setImages] = useState<Array<{ name: string; url: string; role: string }>>([])
  const [articleId, setArticleId] = useState('')
  const [status, setStatus] = useState('draft')

  const fieldDefs = useMemo(
    () => kinds.find((k) => k.kind === kind)?.fields ?? [],
    [kinds, kind],
  )
  const mediaField = useMemo(
    () => fieldDefs.find((f) => f.store === 'attachment')?.key ?? 'media',
    [fieldDefs],
  )
  const fileRef = useRef<HTMLInputElement>(null)

  async function runExtract() {
    if (!kind || !raw.trim()) {
      setMsg('先选业务域并粘贴素材')
      return
    }
    setBusy(true)
    setMsg('')
    try {
      const r = await extractPipeline(kind, raw, source)
      setCandidates(r.candidates)
      setLeftover(r.leftover)
      const initial: Record<string, boolean> = {}
      r.candidates.forEach((c) => {
        initial[c.key] = c.value !== null && c.value !== ''
      })
      setPicked(initial)
      setMsg(
        `识别 ${r.stats.matched}/${r.stats.total} 个字段，剩余 ${r.leftover.length} 行未归类（下方列出，可人工补）`,
      )
    } catch (e) {
      setMsg(`抽取失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  async function onFiles(files: FileList | null) {
    if (!files?.length) return
    setBusy(true)
    try {
      const uploaded = await Promise.all(
        Array.from(files).map(async (f) => ({
          name: f.name,
          url: (await uploadFile(f)).url,
          role: guessRole(f.name, mediaField),
        })),
      )
      setImages((prev) => [...prev, ...uploaded])
      setMsg(`已上传 ${uploaded.length} 张，按文件名分配角色，可手工改`)
    } catch (e) {
      setMsg(`上传失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  async function publish() {
    if (!kind || !articleId.trim()) {
      setMsg('填内容 ID 后才能发布')
      return
    }
    const payload: Record<string, unknown> = { status }
    for (const c of candidates) {
      if (!picked[c.key] || c.value === null || c.value === '') continue
      payload[c.key] = coerce(c, fieldDefs)
    }
    const covers = images.filter((i) => i.role === 'cover').map((i) => i.url)
    const galleries = images.filter((i) => i.role === 'gallery').map((i) => i.url)
    const medias = images.filter((i) => i.role === mediaField)
    if (covers.length) payload.cover = covers[covers.length - 1]
    if (galleries.length) payload.gallery = galleries
    if (medias.length) {
      payload[mediaField] = medias.map((i) => ({ url: i.url, name: i.name, kind: 'image' }))
    }
    setBusy(true)
    setMsg('')
    try {
      const r = await saveArticle(kind, articleId.trim(), payload)
      setMsg(
        `已保存 ${r.kind}/${r.id}；写入 ext ${r.extFields.length} 个字段` +
          (r.droppedFields.length ? `，丢弃未声明字段 ${r.droppedFields.join('、')}` : ''),
      )
    } catch (e) {
      setMsg(`发布失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const preview = useMemo(() => {
    const p: Record<string, unknown> = { status }
    candidates.filter((c) => picked[c.key] && c.value !== null && c.value !== '')
      .forEach((c) => { p[c.key] = coerce(c, fieldDefs) })
    const covers = images.filter((i) => i.role === 'cover').map((i) => i.url)
    const galleries = images.filter((i) => i.role === 'gallery').map((i) => i.url)
    const medias = images.filter((i) => i.role === mediaField)
    if (covers.length) p.cover = covers[covers.length - 1]
    if (galleries.length) p.gallery = galleries
    if (medias.length) p[mediaField] = medias.map((i) => ({ url: i.url, name: i.name, kind: 'image' }))
    return JSON.stringify(p, null, 2)
  }, [candidates, picked, images, mediaField, status, fieldDefs])

  const groups = useMemo(() => {
    const m = new Map<string, PipelineCandidate[]>()
    candidates.forEach((c) => {
      const k = c.group || '其他'
      m.set(k, [...(m.get(k) ?? []), c])
    })
    return Array.from(m.entries())
  }, [candidates])

  return (
    <div className="p-5 max-w-[1100px]">
      <CmsPageHeader
        title="发布流水线"
        desc="素材 → 字段候选 → 人工确认 → 一键发布。机器只搬运，判断留给人。"
      />

      <div className="grid grid-cols-[1fr_360px] gap-4">
        <div className="space-y-4 min-w-0">
          <section className="rounded-lg border border-os-border bg-os-surface p-4">
            <h2 className="text-[13px] font-medium mb-3">1 · 选择业务域并粘贴素材</h2>
            <div className="flex gap-2 flex-wrap items-center">
              <select className="px-2 py-1.5 border border-os-border rounded text-[12px] bg-os-surface"
                value={kind} onChange={(e) => { setKind(e.target.value); setCandidates([]) }}>
                <option value="">选择业务域…</option>
                {kinds.map((k) => <option key={k.kind} value={k.kind}>{k.label} ({k.kind})</option>)}
              </select>
              <select className="px-2 py-1.5 border border-os-border rounded text-[12px] bg-os-surface"
                value={source} onChange={(e) => setSource(e.target.value as 'text' | 'html')}>
                <option value="text">纯文本 / Word 转出</option>
                <option value="html">网页 HTML</option>
              </select>
              <label className="text-[12px] text-os-text-secondary">
                文本文件
                <input ref={fileRef} type="file" accept=".txt,.md,.html,.htm" className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    if (!f) return
                    const text = await f.text()
                    setRaw(text)
                    setSource(f.name.match(/\.html?$/i) ? 'html' : 'text')
                    setMsg(`已读入 ${f.name}（${text.length} 字）`)
                  }} />
              </label>
              <Button size="sm" variant="primary" isDisabled={busy} onPress={() => void fileRef.current?.click()}>
                选文件
              </Button>
              <Button size="sm" variant="primary" isDisabled={busy} onPress={() => void runExtract()}>
                抽取字段
              </Button>
            </div>
            <textarea className="w-full mt-3 px-2 py-2 border border-os-border rounded text-[12px] bg-os-surface font-mono"
              rows={10} value={raw} onChange={(e) => setRaw(e.target.value)}
              placeholder={'标题：南岭禅寺\n价格：120 元/场\n地址：中山市兴中道\n- 停车位 200 个\n- 空调开放'} />
            <p className="mt-1 text-[11px] text-os-text-muted">
              .docx 请先跑 <code>python scripts/pipeline_extract.py 素材.docx</code>，把输出粘到这里。
            </p>
          </section>

          {candidates.length > 0 && (
            <section className="rounded-lg border border-os-border bg-os-surface p-4">
              <h2 className="text-[13px] font-medium mb-3">2 · 确认候选（取消勾选即不写入）</h2>
              <div className="space-y-4">
                {groups.map(([group, items]) => (
                  <div key={group}>
                    <div className="text-[11px] text-os-text-muted mb-2">{group}</div>
                    <div className="space-y-2">
                      {items.map((c) => (
                        <label key={c.key} className="block rounded border border-os-border p-2">
                          <span className="flex items-center gap-2 text-[12px]">
                            <input type="checkbox" checked={!!picked[c.key]}
                              onChange={(e) => setPicked((p) => ({ ...p, [c.key]: e.target.checked }))} />
                            <span className="font-medium">{c.label}</span>
                            <span className="text-os-text-muted">{c.key}</span>
                            {c.required && <span className="text-os-warning">必填</span>}
                            <span className="ml-auto text-[11px]"
                              style={{ color: c.confidence >= 0.9 ? '#0F6E56' : c.confidence >= 0.6 ? '#854F0B' : '#993C1D' }}>
                              {Math.round(c.confidence * 100)}%
                            </span>
                          </span>
                          <input className="mt-1.5 w-full px-2 py-1 border border-os-border rounded text-[12px] bg-os-surface"
                            value={Array.isArray(c.value) ? c.value.join('\n') : (c.value == null ? '' : String(c.value))}
                            onChange={(e) => setCandidates((cs) => cs.map((x) =>
                              x.key === c.key ? { ...x, value: e.target.value } : x))} />
                          {c.evidence && <span className="block mt-1 text-[11px] text-os-text-muted truncate" title={c.evidence}>
                            依据：{c.evidence}
                          </span>}
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              {leftover.length > 0 && (
                <details className="mt-3 text-[12px]">
                  <summary className="cursor-pointer text-os-text-secondary">
                    未归类 {leftover.length} 行（点开看，必要时手工补到上面的字段）
                  </summary>
                  <pre className="mt-2 p-2 bg-os-surface-muted rounded text-[11px] whitespace-pre-wrap">
                    {leftover.join('\n')}
                  </pre>
                </details>
              )}
            </section>
          )}

          <section className="rounded-lg border border-os-border bg-os-surface p-4">
            <h2 className="text-[13px] font-medium mb-3">3 · 批量上传图片并分配角色</h2>
            <label className="inline-block px-3 py-1.5 border border-os-border rounded text-[12px] cursor-pointer">
              选择多张图片
              <input type="file" accept="image/*" multiple className="hidden"
                onChange={(e) => void onFiles(e.target.files)} />
            </label>
            <div className="mt-3 space-y-2">
              {images.map((img, i) => (
                <div key={`${img.url}-${i}`} className="flex items-center gap-2 text-[12px]">
                  <img src={img.url} alt="" className="w-10 h-10 object-cover rounded border border-os-border" />
                  <span className="flex-1 truncate" title={img.name}>{img.name}</span>
                  <select className="px-2 py-1 border border-os-border rounded bg-os-surface"
                    value={img.role} onChange={(e) => setImages((xs) => xs.map((x, j) =>
                      j === i ? { ...x, role: e.target.value } : x))}>
                    <option value="cover">封面（cover）</option>
                    <option value="gallery">图集（gallery）</option>
                    <option value={mediaField}>附件（{mediaField}）</option>
                    <option value="skip">不写入</option>
                  </select>
                  <button type="button" className="text-os-text-muted"
                    onClick={() => setImages((xs) => xs.filter((_, j) => j !== i))}>移除</button>
                </div>
              ))}
              {!images.length && <p className="text-[12px] text-os-text-muted">
                文件名含 cover/封面 自动归封面，gallery/图集 归图集，media/实景 归附件字段；上传后可改。
              </p>}
            </div>
          </section>
        </div>

        <aside className="space-y-4">
          <section className="rounded-lg border border-os-border bg-os-surface p-4">
            <h2 className="text-[13px] font-medium mb-3">4 · 发布</h2>
            <label className="block text-[12px] mb-1">内容 ID</label>
            <input className="w-full px-2 py-1.5 border border-os-border rounded text-[12px] bg-os-surface"
              value={articleId} onChange={(e) => setArticleId(e.target.value)}
              placeholder={`${kind || 'kind'}_custom_01`} />
            <label className="block text-[12px] mt-3 mb-1">状态</label>
            <select className="w-full px-2 py-1.5 border border-os-border rounded text-[12px] bg-os-surface"
              value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="draft">草稿（先不对外）</option>
              <option value="published">已发布</option>
            </select>
            <Button className="w-full mt-4" variant="primary" isDisabled={busy} onPress={() => void publish()}>
              写入内容库
            </Button>
            {msg && <p className="mt-3 text-[12px] text-os-text-secondary">{msg}</p>}
            <p className="mt-3 text-[11px] text-os-text-muted leading-relaxed">
              走的是原编辑器同一个保存接口：字段白名单、必填校验、附件整组替换规则完全一致。
            </p>
          </section>

          <section className="rounded-lg border border-os-border bg-os-surface p-4">
            <h2 className="text-[13px] font-medium mb-2">实际写入的 payload</h2>
            <pre className="text-[11px] font-mono whitespace-pre-wrap break-all max-h-[360px] overflow-auto">
              {preview}
            </pre>
          </section>
        </aside>
      </div>
    </div>
  )
}

function guessRole(name: string, mediaField: string): string {
  const n = name.toLowerCase()
  if (/cover|封面|^f\d+|poster/.test(n)) return 'cover'
  if (/gallery|图集|^g\d+/.test(n)) return 'gallery'
  if (/media|实景|^m\d+|video/.test(n)) return mediaField
  return 'gallery'
}

function coerce(c: PipelineCandidate, defs: FieldDef[]): unknown {
  const d = defs.find((f) => f.key === c.key)
  const numeric = ['number', 'int', 'integer', 'float', 'decimal', 'money'].includes(d?.type ?? '')
  if (numeric && typeof c.value === 'string') {
    const n = Number(c.value.replace(/[^\d.-]/g, ''))
    return Number.isFinite(n) ? n : c.value
  }
  return c.value
}

export const Route = createFileRoute('/nl/pipeline')({
  component: PipelinePage,
})
