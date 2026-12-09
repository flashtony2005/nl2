/**
 * 内容管理 · 编辑表单版式配置
 *
 * 背景：11 个业务域共用一张宽表，/schema/{kind} 下发的字段把「与本领域无关」
 * 的通用列（价格 / 坐标 / 起止时间 / 联系方式…）也一并发了下来。旧版表单只有
 * 「主要信息 / 发布设置」两组，17 个字段（含 5 个 160px 高的富文本）平铺在一个
 * 分组里，找字段靠滚动盲翻。
 *
 * 本文件只描述**展示策略**，不定义业务：字段的标签、控件、必填、下拉来源依旧
 * 全部来自服务端 field_def。做法是给每个 kind 排好「业务语义分组 + 字段顺序」，
 * 没被分组收下的字段自动进入默认折叠的「其他字段」，既不丢数据也不干扰主流程。
 * 以后 field_def 新增字段，会自动落到「其他字段」而不会破坏既有版式。
 */
import type { FieldDef } from '../../api/nl'

export interface SectionDef {
  id: string
  title: string
  hint: string
  keys: string[]
}

export interface KindLayout {
  /** 弹窗顶部一句业务说明，告诉使用者这个分类该填什么 */
  lead: string
  sections: SectionDef[]
  /** 折叠区标题；不同业务域用不同措辞 */
  extraTitle?: string
}

/** 通用兜底：未在 KIND_LAYOUTS 里登记的新业务域，按控件语义自动归类。 */
const FALLBACK: KindLayout = {
  lead: '按下方分组逐项填写；带 * 的是必填项，未列出的字段收纳在「其他字段」。',
  sections: [
    {
      id: 'basic',
      title: '基本信息',
      hint: '标题、分类与摘要，决定列表页和卡片上的第一眼信息。',
      keys: ['title', 'category', 'sportType', 'slotType', 'classType', 'summary'],
    },
    {
      id: 'detail',
      title: '详情内容',
      hint: '正文与各补充说明，支持 HTML 富文本。',
      keys: ['content', 'intro', 'notice', 'flow', 'itinerary', 'highlights', 'safety', 'service',
        'showcase', 'faculty', 'honors', 'charges', 'scoreQuery', 'pastHighlights'],
    },
    {
      id: 'media',
      title: '图片与媒体',
      hint: '封面用于列表卡片，图集用于详情页轮播；图片地址可填相对路径。',
      keys: ['cover', 'gallery', 'video', 'link', 'buyUrl', 'feedToken'],
    },
    {
      id: 'place',
      title: '时间 · 地点 · 联系',
      hint: '预约、报名、导航与客服会用到这些信息。',
      keys: ['price', 'address', 'coords', 'startAt', 'endAt', 'openTime', 'schedule', 'startTime',
        'contact', 'ageRange', 'headcount', 'duration', 'capacity', 'level', 'spec', 'audience', 'slogan'],
    },
    {
      id: 'publish',
      title: '发布设置',
      hint: '草稿不会在小程序展示；排序值越小越靠前。',
      keys: ['status', 'sortOrder', 'featured', 'channel', 'openMode'],
    },
  ],
}

const PUB: SectionDef = {
  id: 'publish',
  title: '发布设置',
  hint: '草稿不会在小程序展示；排序值越小越靠前，推荐位用于首页加权。',
  keys: ['status', 'sortOrder', 'featured', 'channel'],
}

export const KIND_LAYOUTS: Record<string, KindLayout> = {
  home_slot: {
    lead: '首页展示位按「展示位类型」决定出现在小程序首页的哪个位置；图片与跳转链接是核心。',
    extraTitle: '其它通用字段（展示位通常不用）',
    sections: [
      {
        id: 'position',
        title: '展示位定位',
        hint: '按「首页展示位」字段决定落在首屏/入口/功课/法会/经论哪一段；旧场馆版的值域（轮播、广告位等）已不再使用。',
        keys: ['title', 'slotType', 'openMode', 'link', 'summary'],
      },
      {
        id: 'media',
        title: '图片与视频',
        hint: '轮播、宫格、广告位读 cover；视频位读 video。地址可用 Upload/Picture/… 相对路径。',
        keys: ['cover', 'gallery', 'video'],
      },
      {
        id: 'detail',
        title: '正文与排序',
        hint: '点击展示位后进入的富文本内容，以及首页排列顺序。',
        keys: ['content', 'sortOrder'],
      },
      { ...PUB, keys: ['status', 'featured', 'channel'] },
    ],
  },

  course: {
    lead: '课程预约：先定运动类型与类别，再排上课时间、价格，最后补图文与报名须知。',
    extraTitle: '其它通用字段',
    sections: [
      {
        id: 'basic',
        title: '课程信息',
        hint: '运动类型决定小程序课程页的一级 tab，课程类别决定二级筛选。',
        keys: ['title', 'category', 'classType', 'ageRange', 'summary'],
      },
      {
        id: 'arrange',
        title: '课程安排与报名',
        hint: '时间安排写清楚频次与时段；价格为预约页展示的数值。',
        keys: ['schedule', 'spec', 'price', 'startAt', 'endAt', 'contact'],
      },
      {
        id: 'media',
        title: '封面与图集',
        hint: '封面用于课程卡片，图集用于详情页顶部轮播。',
        keys: ['cover', 'gallery'],
      },
      {
        id: 'detail',
        title: '课程介绍与须知',
        hint: '正文是课程详情主体，注意事项会单独展示在报名按钮附近。',
        keys: ['content', 'notice'],
      },
      {
        id: 'place',
        title: '上课地点',
        hint: '地址用于展示，经纬度用于小程序「导航到这里」。',
        keys: ['address', 'coords'],
      },
      PUB,
    ],
  },

  study: {
    lead: '农场研学：以「行程安排 / 亮点 / 安全保障」三段结构呈现，家长最关心安全与适合人群。',
    extraTitle: '其它通用字段',
    sections: [
      {
        id: 'basic',
        title: '项目信息',
        hint: '项目分类用于列表筛选；适合人群与价格写在卡片上。',
        keys: ['title', 'category', 'audience', 'summary', 'price'],
      },
      {
        id: 'plan',
        title: '行程与内容',
        hint: '建议按「行程 → 亮点 → 安全保障 → 正文」的顺序填写，四段各自独立展示。',
        keys: ['itinerary', 'highlights', 'safety', 'content'],
      },
      {
        id: 'media',
        title: '封面与图集',
        hint: '封面用于卡片，图集用于详情页轮播。',
        keys: ['cover', 'gallery'],
      },
      {
        id: 'place',
        title: '集合时间 · 地点 · 联系',
        hint: '集合信息请写进地址，起止时间用于活动状态判断。',
        keys: ['startAt', 'endAt', 'address', 'coords', 'contact'],
      },
      PUB,
    ],
  },

  teambuilding: {
    lead: '团建活动：先给套餐定位（人数 / 时长 / 价格），再把流程与服务说明写清楚。',
    extraTitle: '其它通用字段',
    sections: [
      {
        id: 'basic',
        title: '套餐信息',
        hint: '适合人数与时长是选套餐的关键，摘要会出现在卡片上。',
        keys: ['title', 'category', 'headcount', 'duration', 'summary', 'price'],
      },
      {
        id: 'plan',
        title: '流程与服务',
        hint: '流程安排、服务说明、注意事项与正文建议逐段填写，避免全部堆进正文。',
        keys: ['flow', 'service', 'notice', 'content'],
      },
      {
        id: 'media',
        title: '封面与图集',
        hint: '封面用于卡片，图集用于详情页轮播。',
        keys: ['cover', 'gallery'],
      },
      {
        id: 'place',
        title: '活动时间 · 地点 · 联系',
        hint: '团建多为预约制，联系电话务必填写。',
        keys: ['startAt', 'endAt', 'address', 'coords', 'contact'],
      },
      PUB,
    ],
  },

  buddy: {
    lead: '找搭子：一条招募帖，重点是运动类型、招募人数、活动时间和联系方式。',
    extraTitle: '其它通用字段',
    sections: [
      {
        id: 'basic',
        title: '招募信息',
        hint: '运动类型必填；人数、水平、活动时间决定谁来报名。',
        keys: ['title', 'sportType', 'summary', 'capacity', 'level', 'startTime'],
      },
      {
        id: 'detail',
        title: '详情与须知',
        hint: '正文写玩法，注意事项写集合与装备要求；跳转链接可指向外部报名页。',
        keys: ['content', 'notice', 'link'],
      },
      {
        id: 'media',
        title: '封面与图集',
        hint: '封面用于招募卡片，图集用于详情页。',
        keys: ['cover', 'gallery'],
      },
      {
        id: 'place',
        title: '集合地点 · 费用 · 联系',
        hint: '费用可填 0 表示免费；坐标用于导航。',
        keys: ['price', 'address', 'coords', 'contact', 'startAt', 'endAt'],
      },
      PUB,
    ],
  },

  gear: {
    lead: '体育用品：商品信息以「卖点 + 价格 + 购买链接」为主，其余时空字段一般不用。',
    extraTitle: '其它通用字段（商品通常不用）',
    sections: [
      {
        id: 'basic',
        title: '商品信息',
        hint: '标题与摘要用于卡片，购买链接是商品页的主要转化入口。',
        keys: ['title', 'summary', 'price', 'buyUrl'],
      },
      {
        id: 'detail',
        title: '商品详情',
        hint: '正文支持 HTML，可插入规格表与实拍图。',
        keys: ['content'],
      },
      {
        id: 'media',
        title: '封面与图集',
        hint: '封面用于商品卡片，图集用于详情页轮播。',
        keys: ['cover', 'gallery'],
      },
      PUB,
    ],
  },

  event: {
    lead: '赛事活动：起止时间是核心，成绩查询与往期精彩单独成段，便于赛前赛后切换。',
    extraTitle: '其它通用字段',
    sections: [
      {
        id: 'basic',
        title: '赛事信息',
        hint: '起止时间决定「报名中 / 进行中 / 已结束」状态。',
        keys: ['title', 'summary', 'startAt', 'endAt', 'price'],
      },
      {
        id: 'detail',
        title: '赛事内容',
        hint: '正文写规程与报名办法；成绩查询、往期精彩会单独展示。',
        keys: ['content', 'scoreQuery', 'pastHighlights'],
      },
      {
        id: 'media',
        title: '海报与图集',
        hint: '封面即赛事海报，图集用于现场照片。',
        keys: ['cover', 'gallery'],
      },
      {
        id: 'place',
        title: '赛址与联系',
        hint: '地址用于展示，坐标用于导航，联系人用于赛事咨询。',
        keys: ['address', 'coords', 'contact'],
      },
      PUB,
    ],
  },

  venue: {
    lead: '场地预约：场地类型与开放时间决定能否被约，收费标准、注意事项要写在前面。',
    extraTitle: '其它通用字段',
    sections: [
      {
        id: 'basic',
        title: '场地信息',
        hint: '场地类型必填；开放时间写清楚工作日 / 周末时段。',
        keys: ['title', 'category', 'openTime', 'summary'],
      },
      {
        id: 'detail',
        title: '介绍 · 收费 · 须知',
        hint: '收费标准与注意事项是预约决策信息，不要混在正文里。',
        keys: ['intro', 'charges', 'notice', 'content'],
      },
      {
        id: 'media',
        title: '场地照片',
        hint: '封面用于场地卡片，图集用于详情页轮播。',
        keys: ['cover', 'gallery'],
      },
      {
        id: 'place',
        title: '位置与联系',
        hint: '地址用于展示，经纬度用于小程序导航，价格用于计费展示。',
        keys: ['address', 'coords', 'contact', 'price'],
      },
      PUB,
    ],
  },

  company: {
    lead: '寺院概况：全站只维护一条，重点是宗风定位、始建沿革、住持与客堂信息。',
    extraTitle: '其它通用字段（简介通常不用）',
    sections: [
      {
        id: 'basic',
        title: '寺院信息',
        hint: '标题与宣传语出现在关于我们页顶部，摘要用于分享卡片。',
        keys: ['title', 'slogan', 'summary'],
      },
      {
        id: 'detail',
        title: '寺院介绍',
        hint: '正文为主体，师资力量与荣誉资质建议分成两段独立排版。',
        keys: ['content', 'faculty', 'honors'],
      },
      {
        id: 'media',
        title: '形象图片',
        hint: '封面用于页头，图集用于殿堂与山林实景展示。',
        keys: ['cover', 'gallery'],
      },
      {
        id: 'place',
        title: '联系方式',
        hint: '电话、地址与坐标用于「联系我们」与地图。',
        keys: ['contact', 'address', 'coords'],
      },
      PUB,
    ],
  },

  construction: {
    lead: '场地建设：以工程案例为主，工程展示与正文分开，图片是最主要的内容。',
    extraTitle: '其它通用字段（案例通常不用）',
    sections: [
      {
        id: 'basic',
        title: '项目信息',
        hint: '标题写项目名称，摘要写一句话亮点。',
        keys: ['title', 'summary'],
      },
      {
        id: 'detail',
        title: '工程展示',
        hint: '工程展示可放施工流程与工艺说明，正文放项目背景与成果。',
        keys: ['showcase', 'content'],
      },
      {
        id: 'media',
        title: '案例图片',
        hint: '封面用于案例卡片，图集用于前后对比与现场照片。',
        keys: ['cover', 'gallery'],
      },
      PUB,
    ],
  },

  tutorial: {
    lead: '视频号教学：教学类型用于筛选，feedToken 是视频号凭证，正文写文字讲义。',
    extraTitle: '其它通用字段（教学通常不用）',
    sections: [
      {
        id: 'basic',
        title: '教学信息',
        hint: '教学类型用于列表筛选，feedToken 对应视频号视频。',
        keys: ['title', 'category', 'summary', 'feedToken'],
      },
      {
        id: 'detail',
        title: '文字讲义',
        hint: '正文支持 HTML，可插入动作分解图。',
        keys: ['content'],
      },
      {
        id: 'media',
        title: '封面与图集',
        hint: '封面即视频封面，图集用于动作分解。',
        keys: ['cover', 'gallery'],
      },
      PUB,
    ],
  },
}

export interface ResolvedSection extends SectionDef {
  fields: FieldDef[]
}

export interface ResolvedLayout {
  lead: string
  sections: ResolvedSection[]
  extraTitle: string
  /** 未纳入业务分组的通用字段：默认折叠展示，不删除、不丢数据 */
  extraFields: FieldDef[]
  /** 用于必填校验：所有可编辑字段（含折叠区） */
  editable: FieldDef[]
}

/** 元数据里 store=derived / widget=hidden 的字段不渲染（写了也会被服务端丢弃）。 */
export function editableFields(fields: FieldDef[]): FieldDef[] {
  return fields.filter((f) => f.store !== 'derived' && f.widget !== 'hidden')
}

/**
 * 把「元数据字段」按版式配置解析成分组。
 * 未被任何分组引用的可编辑字段一律进 extraFields，保证新增字段不会凭空消失。
 */
export function resolveLayout(kind: string, fields: FieldDef[]): ResolvedLayout {
  const editable = editableFields(fields)
  const layout = KIND_LAYOUTS[kind] ?? FALLBACK
  const byKey = new Map(editable.map((f) => [f.key, f]))
  const used = new Set<string>()

  const sections: ResolvedSection[] = layout.sections
    .map((s) => {
      const picked = s.keys
        .filter((k) => byKey.has(k) && !used.has(k))
        .map((k) => {
          used.add(k)
          return byKey.get(k)!
        })
      return { ...s, fields: picked }
    })
    .filter((s) => s.fields.length > 0)

  return {
    lead: layout.lead,
    sections,
    extraTitle: layout.extraTitle ?? '其它通用字段',
    extraFields: editable.filter((f) => !used.has(f.key)),
    editable,
  }
}

/** 整行字段：长文本 / 富文本 / 图集 / 坐标 / 带预览的媒体，以及标题与摘要。 */
export function fieldSpan(f: FieldDef): 1 | 2 {
  if (['richtext', 'textarea', 'images', 'coords', 'image', 'video'].includes(f.widget)) return 2
  if (['title', 'summary', 'content'].includes(f.key)) return 2
  return 1
}
