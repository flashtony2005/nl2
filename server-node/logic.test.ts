import test from 'node:test'
import assert from 'node:assert/strict'
import { permissionsForRole, signToken, verifyToken } from './auth.ts'
import {
  buildFullSchema,
  computeOverview,
  createStore,
  extractPipelineCandidates,
  filterArticles,
  patchArticleItem,
  upsertArticle,
} from './store.ts'
import {
  applyMeritNotify,
  calcMeritAmountFen,
  createInitialMeritState,
  createMeritOrder,
  encryptNotifyResource,
  formatYuanFromFen,
  maskPhone,
  refundMeritOrder,
} from './merit.ts'

test('auth token signs, verifies, and rejects tampered or expired tokens', () => {
  const token = signToken({ sub: 'u_owner', username: 'owner', role: 'owner' }, 3600, 'test-secret')
  const payload = verifyToken(token, 'test-secret')
  assert.ok(payload)
  assert.equal(payload.sub, 'u_owner')
  assert.equal(payload.role, 'owner')

  assert.equal(verifyToken(`${token}x`, 'test-secret'), null)
  assert.equal(verifyToken(token, 'wrong-secret'), null)

  const expired = signToken({ sub: 'u_owner', username: 'owner', role: 'owner' }, -10, 'test-secret')
  assert.equal(verifyToken(expired, 'test-secret'), null)
})

test('permissionsForRole grants wildcard to owner and scoped sets to editor/viewer', () => {
  assert.deepEqual(permissionsForRole('owner'), ['*'])
  assert.ok(permissionsForRole('editor').includes('content.articles.update'))
  assert.ok(!permissionsForRole('viewer').includes('content.articles.update'))
})

test('buildFullSchema excludes disabled internal asset kind and merges common fields', () => {
  const store = createStore()
  const schema = buildFullSchema(store)
  assert.equal(schema.commonKind, '*')
  assert.ok(schema.kinds.length >= 14)
  assert.ok(!schema.kinds.some((k) => k.kind === 'asset'))
  const eventSchema = schema.kinds.find((k) => k.kind === 'nl_event')
  assert.ok(eventSchema)
  assert.ok(eventSchema.fields.some((f) => f.key === 'title'))
  assert.ok(eventSchema.fields.some((f) => f.key === 'lunarDate'))
})

test('upsertArticle, patchArticleItem, and filterArticles preserve data accurately', () => {
  const store = createStore()
  const { article, extFields } = upsertArticle(store, 'nl_event', 'winter_foqi', {
    title: '冬季精进佛七',
    summary: '农历十一月十七阿弥陀佛圣诞精进佛七',
    content: '每日四支香念佛共修。',
    status: 'draft',
    categoryId: 'cat_evt_annual',
    lunarDate: '农历十一月十七',
    venue: '大雄宝殿',
  })

  assert.equal(article._articleId, 'nl_event_winter_foqi')
  assert.equal(article.categories[0]?.code, 'annual')
  assert.ok(extFields.includes('lunarDate'))

  // Draft excluded by default, included when all=1
  const pubOnly = filterArticles(store, 'nl_event', { kw: '冬季精进' })
  assert.equal(pubOnly.length, 0)
  const withDraft = filterArticles(store, 'nl_event', { kw: '冬季精进', all: '1' })
  assert.equal(withDraft.length, 1)

  // Patch status without wiping content or ext fields
  const patched = patchArticleItem(store, 'nl_event', 'winter_foqi', { status: 'published' })
  assert.ok(patched)
  assert.equal(patched.status, 'published')
  assert.equal(patched.content, '每日四支香念佛共修。')
  assert.equal(patched.lunarDate, '农历十一月十七')
})

test('computeOverview counts articles, categories, and health accurately', () => {
  const store = createStore()
  const ov = computeOverview(store)
  assert.ok(ov.articles >= 10)
  assert.ok(ov.categories >= 10)
  assert.equal(ov.health.orphanAttachments, 0)
  assert.equal(ov.health.uncategorized, 0)
})

test('extractPipelineCandidates maps labeled lines and tracks leftover lines', () => {
  const store = createStore()
  const raw = '腊八施粥祈福通启\n农历十二月初八施粥结缘\n举行殿堂：山门广场\n农历日期：农历十二月初八\n温馨提示：请自带环保餐具'
  const res = extractPipelineCandidates(store, 'nl_event', raw, 'text')
  assert.equal(res.kind, 'nl_event')
  const titleCand = res.candidates.find((c) => c.key === 'title')
  const venueCand = res.candidates.find((c) => c.key === 'venue')
  assert.equal(titleCand?.value, '腊八施粥祈福通启')
  assert.equal(venueCand?.value, '山门广场')
  assert.ok(res.stats.matched >= 4)
  assert.ok(res.leftover.some((l) => l.includes('自带环保餐具')))
})

import {
  cancelRegistration,
  checkinRegistration,
  computeActivityStats,
  createInitialSignupState,
  extractEmbedIdsFromContent,
  findEmbeddedActivitiesForArticle,
  isActivityPubliclyVisible,
  promoteRegistration,
  registerForActivity,
  restoreRegistration,
} from './signups.ts'

test('signup supports arbitrary participant roles, waitlist overflow, and duplicate rejection', () => {
  const state = createInitialSignupState()
  // act_spring_foqi has capacity=2, 2 seeded confirmed/checked_in + 1 waitlisted
  const r1 = registerForActivity(state, 'act_spring_foqi', {
    name: '王善信',
    phone: '13600001111',
    roleLabel: '信众',
  })
  assert.equal(r1.ok, true)
  if (!r1.ok) return
  assert.equal(r1.registration.status, 'waitlisted')
  assert.equal(r1.registration.roleLabel, '信众')
  assert.equal(r1.waitlistRank, 2)
  assert.match(r1.registration.checkinCode, /^NL\d{4}$/)

  // Duplicate phone rejected
  const dup = registerForActivity(state, 'act_spring_foqi', {
    name: '王善信',
    phone: '13600001111',
    roleLabel: '信众',
  })
  assert.equal(dup.ok, false)
})

test('cancelRegistration auto-promotes earliest waitlisted person and restoreRegistration cleanly undoes both', () => {
  const state = createInitialSignupState()
  // reg_seed_02 (周善信) is confirmed; reg_seed_03 (陈志远) is waitlisted
  const cancelRes = cancelRegistration(state, 'reg_seed_02')
  assert.equal(cancelRes.ok, true)
  if (!cancelRes.ok) return
  assert.equal(cancelRes.registration.status, 'cancelled')
  assert.equal(cancelRes.promoted?.id, 'reg_seed_03')
  assert.equal(cancelRes.promoted?.status, 'confirmed')

  // Undo restores reg_seed_02 back to confirmed and demotes reg_seed_03 back to waitlisted
  const undoRes = restoreRegistration(state, 'reg_seed_02', 'confirmed', cancelRes.promoted?.id)
  assert.equal(undoRes.ok, true)
  assert.equal(state.registrations.find((r) => r.id === 'reg_seed_02')?.status, 'confirmed')
  assert.equal(state.registrations.find((r) => r.id === 'reg_seed_03')?.status, 'waitlisted')
})

test('checkinRegistration checks in confirmed by code or phone and blocks waitlisted/cancelled', () => {
  const state = createInitialSignupState()
  // Waitlisted blocked until promoted
  const blocked = checkinRegistration(state, 'act_spring_foqi', 'NL3091')
  assert.equal(blocked.ok, false)

  // Confirmed succeeds by code
  const okCheck = checkinRegistration(state, 'act_spring_foqi', 'NL2046')
  assert.equal(okCheck.ok, true)
  if (okCheck.ok) {
    assert.equal(okCheck.registration.status, 'checked_in')
    assert.ok(okCheck.registration.checkedInAt)
  }

  // Manual promote allows subsequent check-in
  const prom = promoteRegistration(state, 'reg_seed_03')
  assert.equal(prom.ok, true)
  const afterProm = checkinRegistration(state, 'act_spring_foqi', 'NL3091')
  assert.equal(afterProm.ok, true)
})

test('displayUntil hides expired activities from public & embedded articles while keeping them visible in admin', () => {
  const state = createInitialSignupState()
  const expired = state.activities.find((a) => a.id === 'act_expired_laba')!
  const active = state.activities.find((a) => a.id === 'act_spring_foqi')!

  assert.equal(isActivityPubliclyVisible(expired), false)
  assert.equal(isActivityPubliclyVisible(active), true)
  assert.equal(computeActivityStats(expired, state.registrations).isExpiredDisplay, true)

  // Both act_spring_foqi and act_expired_laba are linked to nl_article_spring_retreat
  const fakeArticle = {
    _articleId: 'nl_article_spring_retreat',
    content: '正文内容\n[[signup:act_zhiguan_study]]',
  }
  assert.deepEqual(extractEmbedIdsFromContent(fakeArticle.content), ['act_zhiguan_study'])

  const publicEmbedded = findEmbeddedActivitiesForArticle(state, fakeArticle, Date.now(), false)
  assert.ok(publicEmbedded.some((a) => a.id === 'act_spring_foqi'))
  assert.ok(publicEmbedded.some((a) => a.id === 'act_zhiguan_study'))
  assert.ok(!publicEmbedded.some((a) => a.id === 'act_expired_laba'))

  const adminEmbedded = findEmbeddedActivitiesForArticle(state, fakeArticle, Date.now(), true)
  assert.ok(adminEmbedded.some((a) => a.id === 'act_expired_laba'))
})

test('merit server-side pricing computes exact integer fen and rejects invalid counts or out-of-range amounts', () => {
  const state = createInitialMeritState()
  const lamp7 = calcMeritAmountFen(state.projects, {
    projectCode: 'diandeng',
    optionCode: 'day',
    count: 7,
  })
  assert.equal(lamp7.ok, true)
  if (lamp7.ok) {
    assert.equal(lamp7.amountFen, 21000)
    assert.equal(formatYuanFromFen(lamp7.amountFen), '210')
  }

  // Zero / fractional days rejected
  assert.equal(
    calcMeritAmountFen(state.projects, { projectCode: 'diandeng', optionCode: 'day', count: 0 }).ok,
    false,
  )
  assert.equal(
    calcMeritAmountFen(state.projects, { projectCode: 'diandeng', optionCode: 'day', count: 1.5 }).ok,
    false,
  )

  // Custom amount below minimum rejected
  assert.equal(
    calcMeritAmountFen(state.projects, { projectCode: 'gongdexiang', optionCode: 'custom', customAmountFen: 50 }).ok,
    false,
  )
})

test('merit AES-256-GCM notify verifies amount, rejects tampering, enforces idempotency, and supports refund', () => {
  const state = createInitialMeritState()
  const created = createMeritOrder(state, {
    projectCode: 'diandeng',
    optionCode: 'day',
    count: 3,
    donorName: '测试善信',
    wish: '阖家安康',
    phone: '13807349988',
    source: 'kiosk',
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.equal(created.order.amountFen, 9000)
  assert.equal(created.order.status, 'NOTPAY')
  assert.equal(maskPhone(created.order.phone), '138****9988')

  // Forged amount mismatch must be rejected
  const badAmountRes = encryptNotifyResource({
    out_trade_no: created.order.outTradeNo,
    transaction_id: 'TX_BAD',
    trade_state: 'SUCCESS',
    amount: { total: 100, currency: 'CNY' },
  })
  assert.equal(applyMeritNotify(state, badAmountRes).ok, false)
  assert.equal(created.order.status, 'NOTPAY')

  // Tampered ciphertext must be rejected
  const validRes = encryptNotifyResource({
    out_trade_no: created.order.outTradeNo,
    transaction_id: 'TX_OK_001',
    trade_state: 'SUCCESS',
    pay_channel: 'mobile_scan',
    amount: { total: 9000, currency: 'CNY' },
  })
  const tampered = { ...validRes, ciphertext: `${validRes.ciphertext.slice(0, -4)}AAAA` }
  assert.equal(applyMeritNotify(state, tampered).ok, false)

  // Valid encrypted notify succeeds
  const firstApply = applyMeritNotify(state, validRes)
  assert.equal(firstApply.ok, true)
  if (firstApply.ok) {
    assert.equal(firstApply.idempotent, false)
    assert.equal(firstApply.order.status, 'PAID')
  }

  // Duplicate callback is idempotent
  const secondApply = applyMeritNotify(state, validRes)
  assert.equal(secondApply.ok, true)
  if (secondApply.ok) {
    assert.equal(secondApply.idempotent, true)
  }

  // Refund transitions PAID -> REFUND
  const ref = refundMeritOrder(state, created.order.outTradeNo, '测试退款')
  assert.equal(ref.ok, true)
  if (ref.ok) {
    assert.equal(ref.order.status, 'REFUND')
    assert.ok(ref.order.refundNo.startsWith('RF'))
  }
})


