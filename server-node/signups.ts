import crypto from 'node:crypto'
import type { ArticleRecord } from './types.ts'

export type ActivityType = 'fahui' | 'practice' | 'lecture' | 'pilgrimage' | 'volunteer' | 'other'
export type ActivityStatus = 'open' | 'closed' | 'draft'
export type RegistrationStatus = 'confirmed' | 'waitlisted' | 'checked_in' | 'cancelled'

export interface SignupActivity {
  id: string
  title: string
  activityType: ActivityType
  summary: string
  startAt: string
  endAt: string
  timeNote: string
  location: string
  participantRoles: string[]
  signupDeadline: string
  displayUntil: string
  capacity: number
  waitlistEnabled: boolean
  waitlistCapacity: number
  autoPromote: boolean
  articleId: string
  embedPosition: 'bottom' | 'inline' | 'both'
  status: ActivityStatus
  createdAt: string
  updatedAt: string
}

export interface SignupRegistration {
  id: string
  activityId: string
  name: string
  phone: string
  roleLabel: string
  attendeeCount: number
  note: string
  status: RegistrationStatus
  checkinCode: string
  checkedInAt: string
  createdAt: string
}

export interface ActivityStats {
  confirmedCount: number
  waitlistedCount: number
  checkedInCount: number
  cancelledCount: number
  remainingSpots: number | null
  isFull: boolean
  isWaitlistFull: boolean
  isVisible: boolean
  isExpiredDisplay: boolean
  isDeadlinePassed: boolean
  canRegister: boolean
}

export interface SignupState {
  activities: SignupActivity[]
  registrations: SignupRegistration[]
}

export const ACTIVITY_TYPE_LABELS: Record<ActivityType, string> = {
  fahui: '法会',
  practice: '共修',
  lecture: '讲经 / 共读',
  pilgrimage: '朝山参学',
  volunteer: '义工护持',
  other: '其他事务',
}

function isoOffset(daysFromNow: number, hour = 9): string {
  const d = new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000)
  d.setHours(hour, 0, 0, 0)
  return d.toISOString()
}

export function createInitialSignupState(): SignupState {
  const now = new Date().toISOString()
  const activities: SignupActivity[] = [
    {
      id: 'act_spring_foqi',
      title: '鹿岐峰春季精进佛七共修',
      activityType: 'practice',
      summary: '每日四支香绕佛止静，晚间讲《佛说阿弥陀经》要解。名额满后自动进入候补名单，有空位即顺位转正。',
      startAt: isoOffset(5, 5),
      endAt: isoOffset(11, 20),
      timeNote: '农历三月十五至廿一 · 05:00-20:00',
      location: '南岭禅寺 · 大雄宝殿',
      participantRoles: ['信众', '居士', '义工'],
      signupDeadline: isoOffset(4, 18),
      displayUntil: isoOffset(12, 23),
      capacity: 2,
      waitlistEnabled: true,
      waitlistCapacity: 20,
      autoPromote: true,
      articleId: 'nl_article_spring_retreat',
      embedPosition: 'both',
      status: 'open',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'act_vesak_fahui',
      title: '农历四月初八浴佛节祈福法会',
      activityType: 'fahui',
      summary: '恭逢本师释迦牟尼佛圣诞，上午九时浴佛祈福，午间过堂普供大众斋饭，欢迎信众与义工报名参与。',
      startAt: isoOffset(14, 9),
      endAt: isoOffset(14, 15),
      timeNote: '农历四月初八 · 上午 09:00 起香',
      location: '大雄宝殿广场 / 斋堂',
      participantRoles: ['信众', '居士', '护法', '义工'],
      signupDeadline: isoOffset(13, 18),
      displayUntil: isoOffset(15, 22),
      capacity: 120,
      waitlistEnabled: true,
      waitlistCapacity: 30,
      autoPromote: true,
      articleId: 'nl_event_vesak',
      embedPosition: 'both',
      status: 'open',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'act_zhiguan_study',
      title: '《童蒙止观》周末共读班',
      activityType: 'lecture',
      summary: '面向初学与进阶居士，配合日常调息与念佛实修，免费结缘法本。',
      startAt: isoOffset(3, 14),
      endAt: isoOffset(3, 17),
      timeNote: '本周六 14:00-17:00',
      location: '藏经楼 · 阅经堂',
      participantRoles: ['信众', '居士'],
      signupDeadline: isoOffset(2, 20),
      displayUntil: isoOffset(4, 20),
      capacity: 30,
      waitlistEnabled: true,
      waitlistCapacity: 10,
      autoPromote: true,
      articleId: 'nl_article_autumn_lecture',
      embedPosition: 'both',
      status: 'open',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'act_expired_laba',
      title: '腊八施粥结缘活动（已过展示期示例）',
      activityType: 'other',
      summary: '该事项的「展示截止时间」已过期，在前台 H5 和文章中自动隐藏不显示，仅后台保留留档。',
      startAt: isoOffset(-20, 7),
      endAt: isoOffset(-20, 11),
      timeNote: '农历十二月初八 · 07:00-11:00',
      location: '山门广场',
      participantRoles: ['信众', '义工'],
      signupDeadline: isoOffset(-21, 18),
      displayUntil: isoOffset(-15, 23),
      capacity: 50,
      waitlistEnabled: false,
      waitlistCapacity: 0,
      autoPromote: false,
      articleId: 'nl_article_spring_retreat',
      embedPosition: 'bottom',
      status: 'open',
      createdAt: now,
      updatedAt: now,
    },
  ]

  const registrations: SignupRegistration[] = [
    {
      id: 'reg_seed_01',
      activityId: 'act_spring_foqi',
      name: '林慧明',
      phone: '13800138001',
      roleLabel: '居士',
      attendeeCount: 1,
      note: '全程随喜，需素斋',
      status: 'checked_in',
      checkinCode: 'NL1028',
      checkedInAt: now,
      createdAt: new Date(Date.now() - 1000 * 60 * 180).toISOString(),
    },
    {
      id: 'reg_seed_02',
      activityId: 'act_spring_foqi',
      name: '周善信',
      phone: '13800138002',
      roleLabel: '信众',
      attendeeCount: 1,
      note: '首次参加佛七',
      status: 'confirmed',
      checkinCode: 'NL2046',
      checkedInAt: '',
      createdAt: new Date(Date.now() - 1000 * 60 * 120).toISOString(),
    },
    {
      id: 'reg_seed_03',
      activityId: 'act_spring_foqi',
      name: '陈志远',
      phone: '13800138003',
      roleLabel: '义工',
      attendeeCount: 1,
      note: '可协助斋堂行堂',
      status: 'waitlisted',
      checkinCode: 'NL3091',
      checkedInAt: '',
      createdAt: new Date(Date.now() - 1000 * 60 * 60).toISOString(),
    },
    {
      id: 'reg_seed_04',
      activityId: 'act_vesak_fahui',
      name: '李清莲',
      phone: '13900139001',
      roleLabel: '信众',
      attendeeCount: 2,
      note: '携母亲一同浴佛',
      status: 'confirmed',
      checkinCode: 'NL5512',
      checkedInAt: '',
      createdAt: new Date(Date.now() - 1000 * 60 * 90).toISOString(),
    },
    {
      id: 'reg_seed_05',
      activityId: 'act_vesak_fahui',
      name: '张护法',
      phone: '13900139002',
      roleLabel: '义工',
      attendeeCount: 1,
      note: '负责引导秩序',
      status: 'confirmed',
      checkinCode: 'NL6634',
      checkedInAt: '',
      createdAt: new Date(Date.now() - 1000 * 60 * 45).toISOString(),
    },
  ]

  return { activities, registrations }
}

export function isExpiredDisplay(activity: SignupActivity, nowMs = Date.now()): boolean {
  if (!activity.displayUntil) return false
  const untilMs = Date.parse(activity.displayUntil)
  if (Number.isNaN(untilMs)) return false
  return nowMs > untilMs
}

export function isDeadlinePassed(activity: SignupActivity, nowMs = Date.now()): boolean {
  if (!activity.signupDeadline) return false
  const dlMs = Date.parse(activity.signupDeadline)
  if (Number.isNaN(dlMs)) return false
  return nowMs > dlMs
}

export function isActivityPubliclyVisible(activity: SignupActivity, nowMs = Date.now()): boolean {
  if (activity.status === 'draft') return false
  if (isExpiredDisplay(activity, nowMs)) return false
  return true
}

export function computeActivityStats(
  activity: SignupActivity,
  registrations: SignupRegistration[],
  nowMs = Date.now(),
): ActivityStats {
  const mine = registrations.filter((r) => r.activityId === activity.id)
  const confirmedList = mine.filter((r) => r.status === 'confirmed' || r.status === 'checked_in')
  const waitlistedList = mine.filter((r) => r.status === 'waitlisted')
  const checkedInList = mine.filter((r) => r.status === 'checked_in')
  const cancelledList = mine.filter((r) => r.status === 'cancelled')

  const confirmedCount = confirmedList.reduce((acc, r) => acc + Math.max(1, r.attendeeCount || 1), 0)
  const waitlistedCount = waitlistedList.reduce((acc, r) => acc + Math.max(1, r.attendeeCount || 1), 0)
  const checkedInCount = checkedInList.reduce((acc, r) => acc + Math.max(1, r.attendeeCount || 1), 0)
  const cancelledCount = cancelledList.length

  const hasCap = activity.capacity > 0
  const remainingSpots = hasCap ? Math.max(0, activity.capacity - confirmedCount) : null
  const isFull = hasCap && confirmedCount >= activity.capacity
  const isWaitlistFull =
    !activity.waitlistEnabled ||
    (activity.waitlistCapacity > 0 && waitlistedCount >= activity.waitlistCapacity)

  const expiredDisplay = isExpiredDisplay(activity, nowMs)
  const deadlinePassed = isDeadlinePassed(activity, nowMs)
  const visible = isActivityPubliclyVisible(activity, nowMs)
  const canRegister =
    visible &&
    activity.status === 'open' &&
    !deadlinePassed &&
    (!isFull || !isWaitlistFull)

  return {
    confirmedCount,
    waitlistedCount,
    checkedInCount,
    cancelledCount,
    remainingSpots,
    isFull,
    isWaitlistFull,
    isVisible: visible,
    isExpiredDisplay: expiredDisplay,
    isDeadlinePassed: deadlinePassed,
    canRegister,
  }
}

export function extractEmbedIdsFromContent(content: string): string[] {
  const ids: string[] = []
  const re = /\[\[signup:([a-zA-Z0-9_-]+)\]\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(content)) !== null) {
    if (!ids.includes(m[1])) ids.push(m[1])
  }
  return ids
}

export function findEmbeddedActivitiesForArticle(
  state: SignupState,
  article: Pick<ArticleRecord, '_articleId' | 'content'>,
  nowMs = Date.now(),
  includeExpired = false,
): Array<SignupActivity & { stats: ActivityStats; embedToken: string }> {
  const tokenIds = new Set(extractEmbedIdsFromContent(article.content || ''))
  const matched = state.activities.filter(
    (a) => a.articleId === article._articleId || tokenIds.has(a.id),
  )
  return matched
    .filter((a) => includeExpired || isActivityPubliclyVisible(a, nowMs))
    .map((a) => ({
      ...a,
      embedToken: `[[signup:${a.id}]]`,
      stats: computeActivityStats(a, state.registrations, nowMs),
    }))
}

function generateCheckinCode(): string {
  const num = crypto.randomInt(1000, 9999)
  return `NL${num}`
}

export function registerForActivity(
  state: SignupState,
  activityId: string,
  input: {
    name: string
    phone: string
    roleLabel?: string
    attendeeCount?: number
    note?: string
  },
  nowMs = Date.now(),
): { ok: true; registration: SignupRegistration; waitlistRank: number | null } | { ok: false; error: string } {
  const activity = state.activities.find((a) => a.id === activityId)
  if (!activity) return { ok: false, error: '报名事项不存在' }
  if (!isActivityPubliclyVisible(activity, nowMs)) {
    return { ok: false, error: '该事项已超过展示期限或未开放' }
  }
  if (activity.status !== 'open') {
    return { ok: false, error: '该事项已停止报名' }
  }
  if (isDeadlinePassed(activity, nowMs)) {
    return { ok: false, error: '已超过报名截止时间' }
  }

  const name = String(input.name ?? '').trim()
  const phone = String(input.phone ?? '').trim()
  if (!name) return { ok: false, error: '请填写姓名或法名' }
  if (!phone) return { ok: false, error: '请填写联系电话' }

  const dup = state.registrations.find(
    (r) => r.activityId === activityId && r.phone === phone && r.status !== 'cancelled',
  )
  if (dup) {
    return { ok: false, error: `手机号 ${phone} 已报名过本事项（核销码 ${dup.checkinCode}）` }
  }

  const count = Math.min(20, Math.max(1, Number(input.attendeeCount ?? 1) || 1))
  const stats = computeActivityStats(activity, state.registrations, nowMs)

  let nextStatus: RegistrationStatus = 'confirmed'
  if (activity.capacity > 0 && stats.confirmedCount + count > activity.capacity) {
    if (!activity.waitlistEnabled) {
      return { ok: false, error: '名额已满，当前未开放候补名单' }
    }
    if (activity.waitlistCapacity > 0 && stats.waitlistedCount + count > activity.waitlistCapacity) {
      return { ok: false, error: '正选及候补名额均已满' }
    }
    nextStatus = 'waitlisted'
  }

  const roleLabel =
    String(input.roleLabel ?? '').trim() || activity.participantRoles[0] || '信众'

  const reg: SignupRegistration = {
    id: `reg_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
    activityId,
    name,
    phone,
    roleLabel,
    attendeeCount: count,
    note: String(input.note ?? '').trim(),
    status: nextStatus,
    checkinCode: generateCheckinCode(),
    checkedInAt: '',
    createdAt: new Date(nowMs).toISOString(),
  }
  state.registrations.push(reg)

  let waitlistRank: number | null = null
  if (nextStatus === 'waitlisted') {
    const queue = state.registrations
      .filter((r) => r.activityId === activityId && r.status === 'waitlisted')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    waitlistRank = queue.findIndex((r) => r.id === reg.id) + 1
  }

  return { ok: true, registration: reg, waitlistRank }
}

export function promoteRegistration(
  state: SignupState,
  registrationId: string,
): { ok: true; registration: SignupRegistration } | { ok: false; error: string } {
  const reg = state.registrations.find((r) => r.id === registrationId)
  if (!reg) return { ok: false, error: '报名记录不存在' }
  if (reg.status !== 'waitlisted') return { ok: false, error: '仅候补名单记录可转正' }
  reg.status = 'confirmed'
  return { ok: true, registration: reg }
}

export function cancelRegistration(
  state: SignupState,
  registrationId: string,
): { ok: true; registration: SignupRegistration; promoted: SignupRegistration | null } | { ok: false; error: string } {
  const reg = state.registrations.find((r) => r.id === registrationId)
  if (!reg) return { ok: false, error: '报名记录不存在' }
  const wasConfirmed = reg.status === 'confirmed' || reg.status === 'checked_in'
  reg.status = 'cancelled'

  let promoted: SignupRegistration | null = null
  if (wasConfirmed) {
    const activity = state.activities.find((a) => a.id === reg.activityId)
    if (activity?.autoPromote) {
      const stats = computeActivityStats(activity, state.registrations)
      const candidates = state.registrations
        .filter((r) => r.activityId === activity.id && r.status === 'waitlisted')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      const firstFit = candidates.find(
        (c) => activity.capacity === 0 || stats.confirmedCount + c.attendeeCount <= activity.capacity,
      )
      if (firstFit) {
        firstFit.status = 'confirmed'
        promoted = firstFit
      }
    }
  }
  return { ok: true, registration: reg, promoted }
}

export function checkinRegistration(
  state: SignupState,
  activityId: string,
  idOrCode: string,
  nowMs = Date.now(),
): { ok: true; registration: SignupRegistration } | { ok: false; error: string } {
  const key = idOrCode.trim().toUpperCase()
  const reg = state.registrations.find(
    (r) =>
      r.activityId === activityId &&
      (r.id === idOrCode.trim() || r.checkinCode.toUpperCase() === key || r.phone === idOrCode.trim()),
  )
  if (!reg) return { ok: false, error: '未找到匹配的报名记录或核销码' }
  if (reg.status === 'cancelled') return { ok: false, error: '该报名已取消，无法签到' }
  if (reg.status === 'waitlisted') return { ok: false, error: '该人员尚在候补名单，请先转正再签到' }
  if (reg.status === 'checked_in') {
    return { ok: true, registration: reg }
  }
  reg.status = 'checked_in'
  reg.checkedInAt = new Date(nowMs).toISOString()
  return { ok: true, registration: reg }
}

export function restoreRegistration(
  state: SignupState,
  registrationId: string,
  previousStatus: RegistrationStatus,
  demoteRegistrationId?: string | null,
): { ok: true; registration: SignupRegistration } | { ok: false; error: string } {
  const reg = state.registrations.find((r) => r.id === registrationId)
  if (!reg) return { ok: false, error: '报名记录不存在' }
  reg.status = previousStatus
  if (demoteRegistrationId) {
    const promoted = state.registrations.find((r) => r.id === demoteRegistrationId)
    if (promoted && promoted.status === 'confirmed') {
      promoted.status = 'waitlisted'
    }
  }
  return { ok: true, registration: reg }
}

