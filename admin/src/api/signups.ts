import { api } from './client'

export type ActivityType = 'fahui' | 'practice' | 'lecture' | 'pilgrimage' | 'volunteer' | 'other'
export type ActivityStatus = 'open' | 'closed' | 'draft'
export type RegistrationStatus = 'confirmed' | 'waitlisted' | 'checked_in' | 'cancelled'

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

export interface SignupActivityItem {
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
  articleTitle: string
  articleKind: string
  articleLegacyId: string
  embedPosition: 'bottom' | 'inline' | 'both'
  embedToken: string
  status: ActivityStatus
  createdAt: string
  updatedAt: string
  stats: ActivityStats
}

export interface SignupRegistrationItem {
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

export interface SignupActivityPayload {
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
}

export const ACTIVITY_TYPE_LABELS: Record<ActivityType, string> = {
  fahui: '法会',
  practice: '共修',
  lecture: '讲经 / 共读',
  pilgrimage: '朝山参学',
  volunteer: '义工护持',
  other: '其他事务',
}

export const listSignups = () => api<SignupActivityItem[]>('/zb/api/v2/signups')

export const createSignup = (payload: Partial<SignupActivityPayload>) =>
  api<SignupActivityItem>('/zb/api/v2/signups', {
    method: 'POST',
    body: JSON.stringify(payload),
  })

export const updateSignup = (id: string, payload: Partial<SignupActivityPayload>) =>
  api<SignupActivityItem>(`/zb/api/v2/signups/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })

export const deleteSignup = (id: string) =>
  api<{ deleted: number; id?: string }>(`/zb/api/v2/signups/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })

export const listRegistrations = (activityId: string) =>
  api<{ activity: SignupActivityItem; registrations: SignupRegistrationItem[] }>(
    `/zb/api/v2/signups/${encodeURIComponent(activityId)}/registrations`,
  )

export const checkinByCode = (activityId: string, codeOrId: string) =>
  api<SignupRegistrationItem>(`/zb/api/v2/signups/${encodeURIComponent(activityId)}/checkin`, {
    method: 'POST',
    body: JSON.stringify({ code: codeOrId }),
  })

export const promoteRegistrationApi = (regId: string) =>
  api<SignupRegistrationItem>(`/zb/api/v2/signups/registrations/${encodeURIComponent(regId)}/promote`, {
    method: 'POST',
  })

export const cancelRegistrationApi = (regId: string) =>
  api<{ registration: SignupRegistrationItem; promoted: SignupRegistrationItem | null }>(
    `/zb/api/v2/signups/registrations/${encodeURIComponent(regId)}/cancel`,
    { method: 'POST' },
  )

export const restoreRegistrationApi = (
  regId: string,
  previousStatus: RegistrationStatus,
  demoteRegistrationId?: string | null,
) =>
  api<SignupRegistrationItem>(`/zb/api/v2/signups/registrations/${encodeURIComponent(regId)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ previousStatus, demoteRegistrationId: demoteRegistrationId ?? null }),
  })

export const embedSignupIntoArticle = (activityId: string, articleId: string, appendToken: boolean) =>
  api<{ activity: SignupActivityItem; articleId: string; token: string }>(
    `/zb/api/v2/signups/${encodeURIComponent(activityId)}/embed-article`,
    {
      method: 'POST',
      body: JSON.stringify({ articleId, appendToken }),
    },
  )
