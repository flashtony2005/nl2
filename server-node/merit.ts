import crypto from 'node:crypto'

export type MeritPricingKind =
  | 'cyclical_amount'
  | 'number_amount'
  | 'fixed_amount'
  | 'custom_amount'

export interface MeritOption {
  code: string
  label: string
  pricingKind: MeritPricingKind
  /** Authoritative unit price in integer fen (cents). 0 for custom_amount. */
  unitPriceFen: number
  unitLabel: string
  /** Preset quantities/days (e.g. [1, 7, 30, 365]) */
  presets?: number[]
  /** Preset amounts in fen for custom_amount */
  amountPresetsFen?: number[]
  minCount?: number
  maxCount?: number
}

export interface MeritProject {
  code: string
  title: string
  /** Short vertical-plaque subtitle (optional) */
  subtitle: string
  description: string
  enabled: boolean
  sortOrder: number
  minFen: number
  maxFen: number
  options: MeritOption[]
  updatedAt: string
}

export type MeritOrderStatus = 'NOTPAY' | 'PAID' | 'REFUND' | 'CLOSED'
export type MeritPayMode = 'test' | 'wechat_jsapi' | 'icbc_ecsp'
export type MeritOrderSource = 'kiosk' | 'online_test' | 'h5'

export interface MeritOrder {
  id: string
  outTradeNo: string
  projectCode: string
  projectTitle: string
  optionCode: string
  optionLabel: string
  pricingKind: MeritPricingKind
  unitPriceFen: number
  unitLabel: string
  count: number
  amountFen: number
  donorName: string
  wish: string
  phone: string
  anonymous: boolean
  status: MeritOrderStatus
  payChannel: string
  source: MeritOrderSource
  transactionId: string
  paidAt: string
  refundNo: string
  refundReason: string
  refundedAt: string
  createdAt: string
  updatedAt: string
}

export interface MeritSettings {
  templeName: string
  mode: MeritPayMode
  kioskIdleSeconds: number
  kioskAutoResetAfterPaidSeconds: number
  notice: string
  tipsWhenSucc: string
  updatedAt: string
}

export interface MeritState {
  settings: MeritSettings
  projects: MeritProject[]
  orders: MeritOrder[]
}

export interface EncryptedNotifyResource {
  algorithm: 'AEAD_AES_256_GCM'
  nonce: string
  associated_data: string
  ciphertext: string
}

export interface DecryptedNotifyPayload {
  out_trade_no: string
  transaction_id: string
  trade_state: 'SUCCESS' | 'REFUND' | 'NOTPAY' | 'CLOSED'
  pay_channel?: string
  amount: {
    total: number
    currency: 'CNY'
  }
  success_time?: string
}

// Ephemeral fallback key for test mode when WX_API_V3_KEY is not configured in env.
// Never hardcoded: generated per process via CSPRNG.
const EPHEMERAL_TEST_KEY = crypto.randomBytes(32)

export function getApiV3Key(): Buffer {
  const envKey = (process.env.WX_API_V3_KEY || '').trim()
  if (envKey.length >= 32) {
    return Buffer.from(envKey.slice(0, 32), 'utf8')
  }
  if (envKey.length > 0) {
    return crypto.createHash('sha256').update(envKey, 'utf8').digest()
  }
  return EPHEMERAL_TEST_KEY
}

export function formatYuanFromFen(fen: number): string {
  const safe = Number.isFinite(fen) ? Math.round(fen) : 0
  const yuan = safe / 100
  return safe % 100 === 0 ? String(yuan) : yuan.toFixed(2)
}

export function maskPhone(phone: string): string {
  const clean = phone.trim()
  if (clean.length < 7) return clean ? '***' : ''
  return `${clean.slice(0, 3)}****${clean.slice(-4)}`
}

export function createInitialMeritState(): MeritState {
  const now = new Date().toISOString()
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600 * 1000).toISOString()

  const projects: MeritProject[] = [
    {
      code: 'jiansi',
      title: '建寺安僧',
      subtitle: '修造道场 · 广种福田',
      description:
        '建寺安僧乃佛门第一大福田。一砖一瓦皆成庄严道场，一念随喜同结清净法缘，令十方信众有安身立命、闻法修行之所。',
      enabled: true,
      sortOrder: 1,
      minFen: 100,
      maxFen: 5_000_000,
      options: [
        { code: 'brick_50', label: '添砖加瓦 50元', pricingKind: 'fixed_amount', unitPriceFen: 5000, unitLabel: '份' },
        { code: 'pillar_200', label: '护持殿堂 200元', pricingKind: 'fixed_amount', unitPriceFen: 20000, unitLabel: '份' },
        { code: 'hall_500', label: '安僧护法 500元', pricingKind: 'fixed_amount', unitPriceFen: 50000, unitLabel: '份' },
        {
          code: 'custom',
          label: '随喜建寺',
          pricingKind: 'custom_amount',
          unitPriceFen: 0,
          unitLabel: '元',
          amountPresetsFen: [10000, 30000, 100000],
        },
      ],
      updatedAt: now,
    },
    {
      code: 'diandeng',
      title: '点灯祈福',
      subtitle: '燃灯供佛 · 智慧光明',
      description:
        '灯是智慧、光明的表征，燃灯供佛是佛门中重要的供养之一。透过供灯的方式，能点燃您心中的“自性灯”，破除无明烦恼，祈愿阖家平安健康、事业顺遂、福慧双增。',
      enabled: true,
      sortOrder: 2,
      minFen: 100,
      maxFen: 5_000_000,
      options: [
        {
          code: 'day',
          label: '天 30/天',
          pricingKind: 'cyclical_amount',
          unitPriceFen: 3000,
          unitLabel: '天',
          presets: [1, 3, 7, 30, 365],
          minCount: 1,
          maxCount: 3650,
        },
        {
          code: 'week_pack',
          label: '七日吉祥灯 210元',
          pricingKind: 'fixed_amount',
          unitPriceFen: 21000,
          unitLabel: '七日',
        },
        {
          code: 'month_pack',
          label: '一月长明灯 880元',
          pricingKind: 'fixed_amount',
          unitPriceFen: 88000,
          unitLabel: '月',
        },
        {
          code: 'year_pack',
          label: '全年光明灯 3600元',
          pricingKind: 'fixed_amount',
          unitPriceFen: 360000,
          unitLabel: '年',
        },
      ],
      updatedAt: now,
    },
    {
      code: 'gongzhai',
      title: '供斋香油',
      subtitle: '供佛及僧 · 资粮圆满',
      description:
        '一粒米中藏日月，半升锅里煮山河。发心设斋供养十方常住三宝及护法香油，令大众色身康泰、道业精进，施者亦获长寿无病、衣食丰足之殊胜果报。',
      enabled: true,
      sortOrder: 3,
      minFen: 100,
      maxFen: 5_000_000,
      options: [
        {
          code: 'suixi_zhai',
          label: '随喜供斋 50/份',
          pricingKind: 'number_amount',
          unitPriceFen: 5000,
          unitLabel: '份',
          presets: [1, 2, 5, 10],
          minCount: 1,
          maxCount: 500,
        },
        {
          code: 'incense_oil',
          label: '殿堂香油 100/份',
          pricingKind: 'number_amount',
          unitPriceFen: 10000,
          unitLabel: '份',
          presets: [1, 2, 3, 6],
          minCount: 1,
          maxCount: 500,
        },
        {
          code: 'custom',
          label: '自定义随喜',
          pricingKind: 'custom_amount',
          unitPriceFen: 0,
          unitLabel: '元',
          amountPresetsFen: [2000, 5000, 10000, 20000],
        },
      ],
      updatedAt: now,
    },
    {
      code: 'gongdexiang',
      title: '功德箱随喜',
      subtitle: '日行一善 · 随缘布施',
      description:
        '功德无分大小，贵在一念清净虔诚。随喜功德箱善款统筹用于寺院日常维护、法务开展及公益慈善，涓滴汇成大海，同沐佛恩。',
      enabled: true,
      sortOrder: 4,
      minFen: 100,
      maxFen: 5_000_000,
      options: [
        {
          code: 'custom',
          label: '随喜金额',
          pricingKind: 'custom_amount',
          unitPriceFen: 0,
          unitLabel: '元',
          amountPresetsFen: [1000, 2000, 5000, 10000, 20000],
        },
      ],
      updatedAt: now,
    },
    {
      code: 'huaguo',
      title: '佛前花果',
      subtitle: '香花净果 · 庄严佛刹',
      description:
        '佛前供花，相好庄严、人见欢喜；佛前供果，早证菩提、所愿圆满。愿以清净鲜花时果献供十方诸佛，祈愿身心清凉、善缘广聚。',
      enabled: true,
      sortOrder: 5,
      minFen: 100,
      maxFen: 5_000_000,
      options: [
        {
          code: 'flower',
          label: '清净鲜花 60/份',
          pricingKind: 'number_amount',
          unitPriceFen: 6000,
          unitLabel: '份',
          presets: [1, 2, 3, 5],
          minCount: 1,
          maxCount: 200,
        },
        {
          code: 'fruit',
          label: '时令净果 60/份',
          pricingKind: 'number_amount',
          unitPriceFen: 6000,
          unitLabel: '份',
          presets: [1, 2, 3, 5],
          minCount: 1,
          maxCount: 200,
        },
        {
          code: 'combo',
          label: '花果圆满供 120/份',
          pricingKind: 'number_amount',
          unitPriceFen: 12000,
          unitLabel: '份',
          presets: [1, 2, 3],
          minCount: 1,
          maxCount: 200,
        },
      ],
      updatedAt: now,
    },
    {
      code: 'fangsheng',
      title: '放生印经',
      subtitle: '戒杀护生 · 法宝流通',
      description:
        '诸供养中，法供养最；诸善业中，护生为首。随喜印经流通使佛法久住世间，随喜科学慈悲护生令有情离苦得乐，福德绵长。',
      enabled: true,
      sortOrder: 6,
      minFen: 100,
      maxFen: 5_000_000,
      options: [
        {
          code: 'sutra',
          label: '助印经书 50/部',
          pricingKind: 'number_amount',
          unitPriceFen: 5000,
          unitLabel: '部',
          presets: [1, 2, 5, 10],
          minCount: 1,
          maxCount: 500,
        },
        {
          code: 'care_life',
          label: '慈悲护生 100/份',
          pricingKind: 'number_amount',
          unitPriceFen: 10000,
          unitLabel: '份',
          presets: [1, 2, 5],
          minCount: 1,
          maxCount: 500,
        },
        {
          code: 'custom',
          label: '随喜助印护生',
          pricingKind: 'custom_amount',
          unitPriceFen: 0,
          unitLabel: '元',
          amountPresetsFen: [5000, 10000, 30000],
        },
      ],
      updatedAt: now,
    },
  ]

  const orders: MeritOrder[] = [
    {
      id: 'mo_seed_01',
      outTradeNo: 'NL20261209081501A1',
      projectCode: 'diandeng',
      projectTitle: '点灯祈福',
      optionCode: 'day',
      optionLabel: '天 30/天',
      pricingKind: 'cyclical_amount',
      unitPriceFen: 3000,
      unitLabel: '天',
      count: 7,
      amountFen: 21000,
      donorName: '林清远阖家',
      wish: '祈愿父母身体健康，阖家平安顺遂',
      phone: '13807341122',
      anonymous: false,
      status: 'PAID',
      payChannel: 'test_qr',
      source: 'kiosk',
      transactionId: '420000249920261209001122',
      paidAt: hoursAgo(3),
      refundNo: '',
      refundReason: '',
      refundedAt: '',
      createdAt: hoursAgo(3),
      updatedAt: hoursAgo(3),
    },
    {
      id: 'mo_seed_02',
      outTradeNo: 'NL20261209093012B2',
      projectCode: 'gongzhai',
      projectTitle: '供斋香油',
      optionCode: 'suixi_zhai',
      optionLabel: '随喜供斋 50/份',
      pricingKind: 'number_amount',
      unitPriceFen: 5000,
      unitLabel: '份',
      count: 2,
      amountFen: 10000,
      donorName: '陈明慧',
      wish: '供养十方常住三宝，增福增慧',
      phone: '13975428899',
      anonymous: false,
      status: 'PAID',
      payChannel: 'test_qr',
      source: 'online_test',
      transactionId: '420000249920261209002233',
      paidAt: hoursAgo(2),
      refundNo: '',
      refundReason: '',
      refundedAt: '',
      createdAt: hoursAgo(2),
      updatedAt: hoursAgo(2),
    },
    {
      id: 'mo_seed_03',
      outTradeNo: 'NL20261209101244C3',
      projectCode: 'huaguo',
      projectTitle: '佛前花果',
      optionCode: 'combo',
      optionLabel: '花果圆满供 120/份',
      pricingKind: 'number_amount',
      unitPriceFen: 12000,
      unitLabel: '份',
      count: 1,
      amountFen: 12000,
      donorName: '善信随喜',
      wish: '六时吉祥，善缘广结',
      phone: '',
      anonymous: true,
      status: 'PAID',
      payChannel: 'test_qr',
      source: 'kiosk',
      transactionId: '420000249920261209003344',
      paidAt: hoursAgo(1),
      refundNo: '',
      refundReason: '',
      refundedAt: '',
      createdAt: hoursAgo(1),
      updatedAt: hoursAgo(1),
    },
  ]

  const envMode = process.env.MERIT_PAY_MODE
  const mode: MeritPayMode =
    envMode === 'wechat_jsapi' || envMode === 'icbc_ecsp' || envMode === 'test' ? envMode : 'test'

  return {
    settings: {
      templeName: '南岭禅寺',
      mode,
      kioskIdleSeconds: 90,
      kioskAutoResetAfterPaidSeconds: 25,
      notice:
        '当前为线上测试模式：室内平板生成真实可扫二维码，手机扫码或点击「模拟支付」均走 AES-256-GCM 加密回调与金额复核入账。',
      tipsWhenSucc: '功德无量，佛光普照，愿您及阖家福慧双增、平安喜乐、六时吉祥。',
      updatedAt: now,
    },
    projects,
    orders,
  }
}

export interface CalcMeritInput {
  projectCode: string
  optionCode?: string
  count?: number
  customAmountFen?: number
}

export type CalcMeritResult =
  | {
      ok: true
      project: MeritProject
      option: MeritOption
      count: number
      amountFen: number
    }
  | { ok: false; error: string }

/**
 * Authoritative server-side amount calculation in integer fen (cents).
 * Never trusts any client-supplied total; always derives price from server project config.
 */
export function calcMeritAmountFen(projects: MeritProject[], input: CalcMeritInput): CalcMeritResult {
  const project = projects.find((p) => p.code === input.projectCode && p.enabled)
  if (!project) {
    return { ok: false, error: '该功德项目暂未开放或不存在' }
  }
  if (!project.options.length) {
    return { ok: false, error: '该项目尚未配置供养档位' }
  }

  const option = input.optionCode
    ? project.options.find((o) => o.code === input.optionCode)
    : project.options[0]
  if (!option) {
    return { ok: false, error: '所选供养档位不存在' }
  }

  if (option.pricingKind === 'fixed_amount') {
    if (!Number.isInteger(option.unitPriceFen) || option.unitPriceFen < project.minFen) {
      return { ok: false, error: '该项目金额配置异常' }
    }
    return { ok: true, project, option, count: 1, amountFen: option.unitPriceFen }
  }

  if (option.pricingKind === 'cyclical_amount' || option.pricingKind === 'number_amount') {
    const rawCount = Number(input.count)
    const minCount = option.minCount ?? 1
    const maxCount = option.maxCount ?? 3650
    if (!Number.isInteger(rawCount) || rawCount < minCount || rawCount > maxCount) {
      return {
        ok: false,
        error: `请输入 ${minCount} 至 ${maxCount} 之间的整数${option.unitLabel}数`,
      }
    }
    const amountFen = option.unitPriceFen * rawCount
    if (!Number.isSafeInteger(amountFen) || amountFen < project.minFen || amountFen > project.maxFen) {
      return {
        ok: false,
        error: `单笔功德金额需在 ¥${formatYuanFromFen(project.minFen)} 至 ¥${formatYuanFromFen(project.maxFen)} 之间`,
      }
    }
    return { ok: true, project, option, count: rawCount, amountFen }
  }

  // custom_amount
  const fen = Number(input.customAmountFen)
  if (!Number.isInteger(fen) || fen < project.minFen || fen > project.maxFen) {
    return {
      ok: false,
      error: `随喜金额需在 ¥${formatYuanFromFen(project.minFen)} 至 ¥${formatYuanFromFen(project.maxFen)} 之间`,
    }
  }
  return { ok: true, project, option, count: 1, amountFen: fen }
}

export function generateOutTradeNo(): string {
  const d = new Date()
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  const stamp =
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase()
  return `NL${stamp}${rand}`
}

export interface CreateMeritOrderInput extends CalcMeritInput {
  donorName?: string
  wish?: string
  phone?: string
  anonymous?: boolean
  source?: MeritOrderSource
}

export function createMeritOrder(
  state: MeritState,
  input: CreateMeritOrderInput,
): { ok: true; order: MeritOrder } | { ok: false; error: string } {
  const calc = calcMeritAmountFen(state.projects, input)
  if (!calc.ok) return calc

  const anonymous = input.anonymous === true
  const rawName = String(input.donorName ?? '').trim().slice(0, 40)
  const donorName = anonymous ? '十方善信' : rawName || '十方善信'
  const wish = String(input.wish ?? '').trim().slice(0, 200)
  const phone = String(input.phone ?? '').trim().slice(0, 20)
  if (phone && !/^[0-9+\-\s]{6,20}$/.test(phone)) {
    return { ok: false, error: '联系电话格式不正确' }
  }

  const source: MeritOrderSource =
    input.source === 'kiosk' || input.source === 'h5' || input.source === 'online_test'
      ? input.source
      : 'online_test'

  const now = new Date().toISOString()
  const order: MeritOrder = {
    id: `mo_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    outTradeNo: generateOutTradeNo(),
    projectCode: calc.project.code,
    projectTitle: calc.project.title,
    optionCode: calc.option.code,
    optionLabel: calc.option.label,
    pricingKind: calc.option.pricingKind,
    unitPriceFen: calc.option.unitPriceFen,
    unitLabel: calc.option.unitLabel,
    count: calc.count,
    amountFen: calc.amountFen,
    donorName,
    wish,
    phone,
    anonymous,
    status: 'NOTPAY',
    payChannel: state.settings.mode === 'test' ? 'test_qr' : state.settings.mode,
    source,
    transactionId: '',
    paidAt: '',
    refundNo: '',
    refundReason: '',
    refundedAt: '',
    createdAt: now,
    updatedAt: now,
  }

  state.orders.unshift(order)
  return { ok: true, order }
}

/**
 * Encrypts a callback payload using WeChat Pay v3 AEAD_AES_256_GCM format:
 * ciphertext = base64(encryptedBytes || 16-byte authTag).
 */
export function encryptNotifyResource(
  payload: DecryptedNotifyPayload,
  apiV3Key: Buffer = getApiV3Key(),
): EncryptedNotifyResource {
  const nonce = crypto.randomBytes(12).toString('hex').slice(0, 12)
  const associatedData = 'transaction'
  const cipher = crypto.createCipheriv('aes-256-gcm', apiV3Key, Buffer.from(nonce, 'utf8'))
  cipher.setAAD(Buffer.from(associatedData, 'utf8'))
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ])
  const authTag = cipher.getAuthTag()
  return {
    algorithm: 'AEAD_AES_256_GCM',
    nonce,
    associated_data: associatedData,
    ciphertext: Buffer.concat([encrypted, authTag]).toString('base64'),
  }
}

export function decryptNotifyResource(
  resource: EncryptedNotifyResource,
  apiV3Key: Buffer = getApiV3Key(),
): DecryptedNotifyPayload {
  if (!resource || resource.algorithm !== 'AEAD_AES_256_GCM') {
    throw new Error('不支持的回调加密算法')
  }
  const raw = Buffer.from(resource.ciphertext || '', 'base64')
  if (raw.length <= 16) {
    throw new Error('加密密文长度无效')
  }
  const authTag = raw.subarray(raw.length - 16)
  const data = raw.subarray(0, raw.length - 16)
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    apiV3Key,
    Buffer.from(resource.nonce || '', 'utf8'),
  )
  decipher.setAuthTag(authTag)
  if (resource.associated_data) {
    decipher.setAAD(Buffer.from(resource.associated_data, 'utf8'))
  }
  const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  return JSON.parse(plain) as DecryptedNotifyPayload
}

/**
 * Applies an encrypted payment callback (decrypt -> verify amount -> idempotent NOTPAY -> PAID).
 */
export function applyMeritNotify(
  state: MeritState,
  resource: EncryptedNotifyResource,
  apiV3Key: Buffer = getApiV3Key(),
): { ok: true; order: MeritOrder; idempotent: boolean } | { ok: false; error: string } {
  let payload: DecryptedNotifyPayload
  try {
    payload = decryptNotifyResource(resource, apiV3Key)
  } catch {
    return { ok: false, error: '回调报文解密或验签失败' }
  }

  const order = state.orders.find((o) => o.outTradeNo === payload.out_trade_no)
  if (!order) {
    return { ok: false, error: '未找到对应的商户订单' }
  }

  if (payload.trade_state !== 'SUCCESS') {
    return { ok: false, error: `交易状态非成功：${payload.trade_state}` }
  }

  if (!payload.amount || payload.amount.total !== order.amountFen) {
    return { ok: false, error: '实付金额与订单金额不一致，已拒绝入账' }
  }

  if (order.status === 'PAID') {
    return { ok: true, order, idempotent: true }
  }

  if (order.status !== 'NOTPAY') {
    return { ok: false, error: `订单当前状态不可入账：${order.status}` }
  }

  const now = payload.success_time || new Date().toISOString()
  order.status = 'PAID'
  order.transactionId = payload.transaction_id || `TX${Date.now()}`
  order.payChannel = payload.pay_channel || order.payChannel || 'wechat_jsapi'
  order.paidAt = now
  order.updatedAt = now
  return { ok: true, order, idempotent: false }
}

export function refundMeritOrder(
  state: MeritState,
  outTradeNo: string,
  reason = '客堂核实退款',
): { ok: true; order: MeritOrder } | { ok: false; error: string } {
  const order = state.orders.find((o) => o.outTradeNo === outTradeNo)
  if (!order) return { ok: false, error: '功德订单不存在' }
  if (order.status === 'REFUND') {
    return { ok: true, order }
  }
  if (order.status !== 'PAID') {
    return { ok: false, error: '仅已支付的订单可办理退款' }
  }
  const now = new Date().toISOString()
  order.status = 'REFUND'
  order.refundNo = `RF${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`
  order.refundReason = reason.trim().slice(0, 120) || '客堂核实退款'
  order.refundedAt = now
  order.updatedAt = now
  return { ok: true, order }
}

/** Public-safe projection of an order (never exposes unmasked phone number). */
export function toPublicMeritOrder(order: MeritOrder) {
  return {
    outTradeNo: order.outTradeNo,
    projectCode: order.projectCode,
    projectTitle: order.projectTitle,
    optionCode: order.optionCode,
    optionLabel: order.optionLabel,
    unitLabel: order.unitLabel,
    count: order.count,
    amountFen: order.amountFen,
    amountYuan: formatYuanFromFen(order.amountFen),
    donorName: order.anonymous ? '十方善信' : order.donorName,
    wish: order.wish,
    phoneMasked: maskPhone(order.phone),
    status: order.status,
    payChannel: order.payChannel,
    source: order.source,
    transactionId: order.transactionId,
    paidAt: order.paidAt,
    createdAt: order.createdAt,
  }
}

export function computeMeritSummary(state: MeritState) {
  const todayPrefix = new Date().toISOString().slice(0, 10)
  let paidCount = 0
  let paidFen = 0
  let todayCount = 0
  let todayFen = 0
  let pendingCount = 0
  let refundCount = 0

  for (const o of state.orders) {
    if (o.status === 'PAID') {
      paidCount += 1
      paidFen += o.amountFen
      if ((o.paidAt || o.createdAt).startsWith(todayPrefix)) {
        todayCount += 1
        todayFen += o.amountFen
      }
    } else if (o.status === 'NOTPAY') {
      pendingCount += 1
    } else if (o.status === 'REFUND') {
      refundCount += 1
    }
  }

  return {
    paidCount,
    paidFen,
    paidYuan: formatYuanFromFen(paidFen),
    todayCount,
    todayFen,
    todayYuan: formatYuanFromFen(todayFen),
    pendingCount,
    refundCount,
    totalOrders: state.orders.length,
  }
}
