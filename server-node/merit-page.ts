import type { MemoryStore } from './store.ts'

/**
 * Renders the public 「弘法利生 / 点灯祈福」 experience at `/merit/` (supporting both
 * mobile H5 online testing and `?mode=kiosk` indoor tablet QR-guided checkout)
 * AND the phone-scanned checkout page at `/merit/pay/:orderNo`.
 */
export function renderMeritHallHtml(_store: MemoryStore): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover" />
  <title>弘法利生 · 点灯祈福 — 南岭禅寺</title>
  <style>
    :root {
      --crimson-deep: #8C0B23;
      --crimson: #B41231;
      --crimson-bright: #C81D3A;
      --parchment: #F6E6CC;
      --parchment-light: #FFFDF7;
      --plaque-top: #FDE5C2;
      --plaque-bot: #F3CB95;
      --gold: #C89B54;
      --gold-dark: #8C5B20;
      --ink: #472A18;
      --ink-soft: #7A5C43;
      --jade: #28664B;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0; padding: 0; min-height: 100%;
      font-family: "Songti SC", "Noto Serif SC", "STSong", "PingFang SC", "Microsoft YaHei", serif;
      color: var(--ink);
      background: var(--crimson-deep);
      -webkit-font-smoothing: antialiased;
    }
    button, input, textarea { font-family: inherit; }

    /* ── Screen 1: 弘法利生 Crimson Scroll Hall ─────────────────────── */
    .hall-screen {
      min-height: 100vh;
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 16px 16px 88px;
      background-color: var(--crimson-deep);
      background-image:
        radial-gradient(ellipse at 50% 25%, rgba(212, 34, 66, 0.34), rgba(112, 8, 28, 0.72)),
        url('/merit/assets/crimson_scroll_bg.jpg');
      background-size: cover, 118% auto;
      background-position: center, center;
      overflow-x: hidden;
    }
    .hall-topbar {
      width: 100%;
      max-width: 960px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 14px;
      z-index: 5;
    }
    .nav-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 44px;
      padding: 8px 14px;
      border-radius: 6px;
      border: 1px solid rgba(246, 219, 172, 0.55);
      background: rgba(105, 8, 26, 0.62);
      color: #FDE7C2;
      font-size: 13.5px;
      text-decoration: none;
      cursor: pointer;
      backdrop-filter: blur(4px);
      transition: background 0.15s, border-color 0.15s;
    }
    .nav-pill:hover { background: rgba(130, 12, 34, 0.85); border-color: #FDE7C2; }
    .nav-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
    .kiosk-timer {
      font-family: ui-sans-serif, -apple-system, sans-serif;
      font-size: 12px;
      color: #F7D8A5;
      background: rgba(84, 7, 21, 0.65);
      border: 1px solid rgba(246, 219, 172, 0.35);
      padding: 6px 10px;
      border-radius: 6px;
      font-variant-numeric: tabular-nums;
    }

    /* Ornate horizontal plaque: 弘法利生 */
    .hall-plaque-wrap {
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 2px 0 18px;
      position: relative;
      z-index: 4;
    }
    .hall-plaque {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 10px 44px;
      background: linear-gradient(180deg, #9A0E27 0%, #70081B 100%);
      border: 2px solid #E5C185;
      border-radius: 8px;
      box-shadow: 0 6px 20px rgba(48, 2, 10, 0.45), inset 0 0 0 2px rgba(255, 226, 170, 0.25);
      color: #FCE2B3;
      font-size: clamp(22px, 4.8vw, 30px);
      font-weight: 700;
      letter-spacing: 0.32em;
      padding-left: calc(44px + 0.32em);
    }
    .hall-plaque::before,
    .hall-plaque::after {
      content: '❖';
      position: absolute;
      color: #E5C185;
      font-size: 16px;
      letter-spacing: 0;
    }
    .hall-plaque::before { left: 14px; }
    .hall-plaque::after { right: 14px; }

    /* 2x3 vertical plaques grid (mobile & tablet responsive) */
    .plaque-grid {
      width: 100%;
      max-width: 820px;
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 22px 16px;
      justify-items: center;
      position: relative;
      z-index: 4;
    }
    .merit-plaque {
      width: 100%;
      max-width: 134px;
      min-height: 228px;
      padding: 14px 10px 12px;
      border: 2px solid #F6D8A4;
      border-radius: 14px 14px 14px 14px;
      background: linear-gradient(180deg, var(--plaque-top) 0%, var(--plaque-bot) 100%);
      box-shadow:
        0 10px 24px rgba(56, 3, 13, 0.42),
        inset 0 0 0 4px #F9DFB6,
        inset 0 0 0 5.5px #B61B34;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
      position: relative;
      transition: transform 0.18s ease, box-shadow 0.18s ease;
      color: #9C1228;
    }
    .merit-plaque:hover, .merit-plaque:focus-visible {
      transform: translateY(-4px);
      box-shadow:
        0 14px 28px rgba(48, 2, 10, 0.54),
        inset 0 0 0 4px #FFF0D4,
        inset 0 0 0 6px #B61B34;
      outline: none;
    }
    .merit-plaque:active { transform: scale(0.97); }
    .plaque-dot {
      width: 7px; height: 7px; border-radius: 50%;
      background: #A9162E;
      margin-top: 2px;
      flex-shrink: 0;
    }
    .plaque-text {
      writing-mode: vertical-rl;
      text-orientation: upright;
      white-space: nowrap;
      font-size: clamp(18px, 3.8vw, 23px);
      font-weight: 700;
      letter-spacing: 0.12em;
      line-height: 1.15;
      color: #9E1328;
      margin: 6px 0;
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .plaque-ornament {
      width: 44px; height: 24px;
      flex-shrink: 0;
      color: #A6172E;
    }

    .hall-footer-note {
      margin-top: 16px;
      max-width: 700px;
      text-align: center;
      font-family: ui-sans-serif, -apple-system, "PingFang SC", sans-serif;
      font-size: 12px;
      color: rgba(253, 231, 194, 0.9);
      line-height: 1.55;
      z-index: 4;
    }

    /* Bottom-right lotus floating button */
    .lotus-fab {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 25;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 52px;
      padding: 8px 16px 8px 12px;
      border-radius: 999px;
      border: 1.5px solid #E8C58B;
      background: rgba(94, 8, 24, 0.92);
      color: #FDE5BC;
      box-shadow: 0 8px 22px rgba(40, 2, 9, 0.5);
      cursor: pointer;
      font-size: 13.5px;
      font-weight: 600;
    }
    .lotus-fab:hover { background: #7D0B20; }

    /* ── Screen 2: 点灯祈福 / Merit Detail Parchment Page ───────────── */
    .detail-screen {
      min-height: 100vh;
      background: var(--parchment);
      padding-bottom: 48px;
    }
    .detail-hero {
      position: relative;
      width: 100%;
      max-width: 820px;
      margin: 0 auto;
      height: clamp(210px, 32vw, 290px);
      overflow: hidden;
      background: var(--parchment);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .detail-hero img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: center 26%;
      display: block;
    }
    .detail-hero::after {
      content: '';
      position: absolute;
      inset: 0;
      background:
        linear-gradient(180deg, rgba(246, 230, 204, 0.04) 0%, rgba(246, 230, 204, 0) 64%, var(--parchment) 100%),
        linear-gradient(90deg, var(--parchment) 0%, transparent 10%, transparent 90%, var(--parchment) 100%);
      pointer-events: none;
    }
    .detail-back-btn {
      position: absolute;
      top: 14px;
      left: 16px;
      z-index: 10;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 44px;
      padding: 6px 18px;
      border: 1.5px solid #E3BF84;
      border-radius: 6px;
      background: linear-gradient(180deg, #A9132E 0%, #820B20 100%);
      color: #FDE4BA;
      font-size: 14.5px;
      font-weight: 600;
      letter-spacing: 0.14em;
      cursor: pointer;
      box-shadow: 0 4px 12px rgba(72, 8, 18, 0.35);
    }
    .detail-back-btn:hover { filter: brightness(1.08); }

    .detail-top-right {
      position: absolute;
      top: 14px;
      right: 16px;
      z-index: 10;
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .detail-mode-tag {
      padding: 6px 12px;
      border-radius: 6px;
      background: rgba(255, 251, 242, 0.9);
      border: 1px solid #DEC8A2;
      color: #7D5324;
      font-family: ui-sans-serif, -apple-system, sans-serif;
      font-size: 12px;
      font-weight: 600;
    }

    .detail-card-wrap {
      max-width: 760px;
      margin: -28px auto 0;
      padding: 0 14px;
      position: relative;
      z-index: 6;
    }
    .detail-card {
      background: var(--parchment-light);
      border: 2px solid #DFCCA9;
      border-radius: 6px;
      padding: 24px 20px 28px;
      box-shadow:
        0 10px 30px rgba(92, 62, 24, 0.12),
        inset 0 0 0 5px #FFFDF7,
        inset 0 0 0 6.5px #E5D4B3;
      position: relative;
    }
    .card-title-row {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 14px;
      margin-bottom: 16px;
    }
    .card-title-row h1 {
      margin: 0;
      font-size: clamp(20px, 4vw, 26px);
      font-weight: 700;
      color: #6B4416;
      letter-spacing: 0.12em;
    }
    .cloud-svg { width: 58px; height: 22px; color: #B69564; flex-shrink: 0; }

    .desc-box {
      background: #F9F2E6;
      border: 1px solid #EFE3CE;
      border-radius: 4px;
      padding: 14px 16px 10px;
      margin-bottom: 20px;
      color: #5C4938;
      font-size: 14.5px;
      line-height: 1.75;
    }
    .desc-text {
      margin: 0;
      text-indent: 2em;
    }
    .desc-text.is-clamped {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .desc-toggle {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      margin-top: 6px;
      min-height: 30px;
      border: none;
      background: none;
      color: #A07B4A;
      cursor: pointer;
      font-size: 12.5px;
      font-family: ui-sans-serif, -apple-system, sans-serif;
    }

    /* Radio options matching ⊙ 天 30/天 */
    .option-list {
      display: flex;
      flex-wrap: wrap;
      gap: 10px 18px;
      margin-bottom: 18px;
    }
    .option-radio {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 44px;
      padding: 6px 12px 6px 6px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: #6E4A1E;
      font-size: 16px;
      cursor: pointer;
      transition: background 0.15s, border-color 0.15s;
    }
    .option-radio.is-active {
      background: #FAF1E2;
      border-color: #DEC191;
      font-weight: 700;
      color: #5D380E;
    }
    .radio-dot {
      width: 20px; height: 20px;
      border-radius: 50%;
      border: 2px solid #9A723E;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .option-radio.is-active .radio-dot {
      border-color: #8F5A1C;
    }
    .option-radio.is-active .radio-dot::after {
      content: '';
      width: 9px; height: 9px;
      border-radius: 50%;
      background: #8F5A1C;
    }

    /* Duration / quantity row matching 持续时间 [____] 天 */
    .duration-row {
      display: flex;
      align-items: center;
      gap: 14px;
      padding: 12px 4px 10px;
      font-size: 16px;
      color: #6E4A1E;
    }
    .duration-label { flex-shrink: 0; min-width: 76px; }
    .duration-input {
      flex: 1;
      min-width: 80px;
      min-height: 44px;
      border: none;
      border-bottom: 1.5px solid #CBB28A;
      background: transparent;
      font-size: 20px;
      font-weight: 600;
      color: #4A270B;
      text-align: center;
      font-variant-numeric: tabular-nums;
      outline: none;
    }
    .duration-input:focus { border-bottom-color: #9C1228; }
    .duration-unit { font-size: 18px; color: #6E4A1E; flex-shrink: 0; }

    .preset-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin: 6px 0 18px;
    }
    .preset-btn {
      min-height: 40px;
      padding: 6px 14px;
      border-radius: 6px;
      border: 1px solid #DEC8A2;
      background: #FFFBF4;
      color: #6E4A1E;
      font-family: ui-sans-serif, -apple-system, sans-serif;
      font-size: 13.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .preset-btn.is-active {
      border-color: #A4152D;
      background: #FDF0F1;
      color: #A4152D;
      font-weight: 700;
    }

    /* Merit amount box matching 功德金额 ¥ 0 */
    .amount-box {
      display: flex;
      align-items: baseline;
      gap: 18px;
      background: #FAF3E8;
      border: 1px solid #EFE3CE;
      border-radius: 4px;
      padding: 16px 18px;
      margin: 14px 0 18px;
    }
    .amount-label { font-size: 15.5px; color: #6E4A1E; flex-shrink: 0; }
    .amount-value {
      font-size: 32px;
      font-weight: 700;
      color: #7D4D14;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.02em;
    }

    /* Donor & wish fields */
    .donor-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 12px;
      margin-bottom: 18px;
      padding-top: 12px;
      border-top: 1px dashed #E5D5B9;
      font-family: ui-sans-serif, -apple-system, "PingFang SC", sans-serif;
    }
    .field-group label {
      display: block;
      font-size: 12.5px;
      color: #7D5E3C;
      margin-bottom: 5px;
    }
    .field-group input, .field-group textarea {
      width: 100%;
      min-height: 44px;
      padding: 9px 12px;
      border-radius: 6px;
      border: 1px solid #DFCCA9;
      background: #FFFFFF;
      color: #3B2414;
      font-size: 14px;
      outline: none;
    }
    .field-group input:focus, .field-group textarea:focus { border-color: #A4152D; }
    .field-full { grid-column: 1 / -1; }
    .anon-row {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: #6E4A1E;
      margin-bottom: 18px;
      font-family: ui-sans-serif, -apple-system, sans-serif;
      cursor: pointer;
    }
    .anon-row input { width: 18px; height: 18px; accent-color: #A4152D; }

    .error-banner {
      margin-bottom: 14px;
      padding: 10px 14px;
      border-radius: 6px;
      background: #FCEAEA;
      border: 1px solid #E5B2B2;
      color: #9E1B1B;
      font-family: ui-sans-serif, -apple-system, sans-serif;
      font-size: 13px;
    }

    /* Ornate Crimson-Gold Donate Button: 捐 赠 */
    .donate-btn {
      width: 100%;
      max-width: 420px;
      margin: 6px auto 0;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 20px;
      min-height: 54px;
      padding: 12px 24px;
      border: 2px solid #E4BF84;
      border-radius: 10px;
      background: linear-gradient(180deg, #BA1331 0%, #8E0B22 100%);
      color: #FDE5BC;
      font-size: 21px;
      font-weight: 700;
      letter-spacing: 0.36em;
      padding-left: calc(24px + 0.36em);
      box-shadow: 0 8px 22px rgba(138, 11, 34, 0.34), inset 0 0 0 2px rgba(255, 228, 180, 0.25);
      cursor: pointer;
      transition: transform 0.14s, filter 0.14s;
    }
    .donate-btn:hover { filter: brightness(1.06); }
    .donate-btn:active { transform: scale(0.98); }
    .donate-btn:disabled { opacity: 0.55; cursor: not-allowed; }

    /* ── QR Guided Payment Modal & Merit Receipt ────────────────────── */
    .modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 60;
      background: rgba(34, 12, 16, 0.68);
      backdrop-filter: blur(4px);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .modal-card {
      width: 100%;
      max-width: 460px;
      max-height: 92vh;
      overflow-y: auto;
      background: #FFFDF7;
      border: 2px solid #DFC597;
      border-radius: 12px;
      padding: 22px 22px 24px;
      box-shadow: 0 24px 60px rgba(24, 6, 9, 0.5);
      text-align: center;
      font-family: ui-sans-serif, -apple-system, "PingFang SC", sans-serif;
    }
    .modal-title {
      font-family: "Songti SC", "Noto Serif SC", serif;
      font-size: 20px;
      font-weight: 700;
      color: #7D1024;
      margin: 0 0 4px;
    }
    .modal-sub { font-size: 13px; color: #7A5C43; margin: 0 0 14px; }
    .qr-frame {
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      padding: 14px;
      border: 2px solid #E4CCA0;
      border-radius: 10px;
      background: #FFFDF8;
      margin-bottom: 12px;
    }
    .qr-frame img { width: 210px; height: 210px; display: block; }
    .qr-amount {
      font-size: 28px;
      font-weight: 700;
      color: #9C1228;
      font-variant-numeric: tabular-nums;
      margin: 4px 0 8px;
    }
    .qr-meta {
      text-align: left;
      background: #FAF3E8;
      border: 1px solid #EFE3CE;
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 12.5px;
      color: #5C4938;
      line-height: 1.75;
      margin-bottom: 14px;
    }
    .qr-meta b { color: #3D2212; }
    .status-pulse {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 12.5px;
      color: #8C5B20;
      margin-bottom: 14px;
    }
    .dot-pulse {
      width: 8px; height: 8px; border-radius: 50%;
      background: #C97A16;
      animation: pulse 1.4s infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.4; transform: scale(0.8); }
    }
    .modal-actions { display: grid; gap: 10px; }
    .btn-sim-pay {
      min-height: 48px;
      border-radius: 8px;
      border: none;
      background: #236B4A;
      color: #FFFDF7;
      font-size: 14.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-sim-pay:hover { background: #1B553A; }
    .btn-secondary {
      min-height: 44px;
      border-radius: 8px;
      border: 1px solid #DEC8A2;
      background: #FFFBF4;
      color: #5C4026;
      font-size: 13.5px;
      font-weight: 500;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    .btn-secondary:hover { border-color: #9C1228; color: #9C1228; }

    /* Receipt state */
    .receipt-seal {
      width: 60px; height: 60px;
      border-radius: 50%;
      margin: 0 auto 10px;
      background: #E7F4ED;
      border: 2px solid #28664B;
      color: #28664B;
      font-family: "Songti SC", serif;
      font-size: 24px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .receipt-blessing {
      font-family: "Songti SC", serif;
      font-size: 14.5px;
      color: #7D4D14;
      background: #FDF6E7;
      border: 1px solid #EBD7B1;
      border-radius: 8px;
      padding: 10px 12px;
      margin: 12px 0;
      line-height: 1.7;
    }

    /* Recent merit drawer */
    .drawer-list {
      text-align: left;
      max-height: 55vh;
      overflow-y: auto;
      display: grid;
      gap: 8px;
      margin: 12px 0 16px;
    }
    .drawer-item {
      padding: 10px 12px;
      border-radius: 8px;
      background: #FAF3E8;
      border: 1px solid #EFE3CE;
      font-size: 13px;
    }
    .drawer-item-top {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-weight: 600;
      color: #4A270B;
    }
    .drawer-item-sub { font-size: 12px; color: #7A5C43; margin-top: 3px; }

    @media (min-width: 768px) {
      .hall-screen { padding: 18px 28px 64px; }
      .plaque-grid { gap: 20px 32px; }
      .merit-plaque { max-width: 146px; min-height: 222px; }
      .detail-card { padding: 22px 32px 26px; }
    }
  </style>
</head>
<body>
  <div id="root"></div>

  <script>
  (function () {
    const sp = new URLSearchParams(location.search);
    const state = {
      mode: sp.get('mode') === 'kiosk' ? 'kiosk' : 'online',
      loading: true,
      error: '',
      settings: null,
      projects: [],
      recentPaid: [],
      selectedCode: sp.get('project') || '',
      selectedOptionCode: '',
      countStr: '',
      customYuanStr: '',
      donorName: '',
      wish: '',
      phone: '',
      anonymous: false,
      descExpanded: false,
      submitting: false,
      formError: '',
      activeCheckout: null, // { order, payPath, payUrl, qrSvgUrl, mode }
      showLedgerDrawer: false,
      idleSecondsLeft: 90,
      paidResetLeft: null,
    };

    let pollTimer = null;
    let idleTick = null;
    let paidResetTick = null;

    function esc(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function fmtYuan(fen) {
      const n = Math.round(Number(fen) || 0);
      return n % 100 === 0 ? String(n / 100) : (n / 100).toFixed(2);
    }

    function fmtTime(iso) {
      if (!iso) return '—';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      const p = (x) => String(x).padStart(2, '0');
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }

    function resetIdleTimer() {
      const maxIdle = (state.settings && state.settings.kioskIdleSeconds) || 90;
      state.idleSecondsLeft = maxIdle;
    }

    function startIdleWatcher() {
      if (idleTick) clearInterval(idleTick);
      idleTick = setInterval(() => {
        if (state.mode !== 'kiosk') return;
        if (!state.selectedCode && !state.activeCheckout && !state.showLedgerDrawer) {
          resetIdleTimer();
          return;
        }
        state.idleSecondsLeft -= 1;
        const el = document.getElementById('kioskIdleBadge');
        if (el) el.textContent = '平板空闲 ' + Math.max(0, state.idleSecondsLeft) + 's 返回';
        if (state.idleSecondsLeft <= 0) {
          stopPolling();
          state.selectedCode = '';
          state.activeCheckout = null;
          state.showLedgerDrawer = false;
          state.formError = '';
          resetIdleTimer();
          render();
        }
      }, 1000);
    }

    ['pointerdown', 'keydown', 'input', 'touchstart'].forEach((ev) => {
      window.addEventListener(ev, resetIdleTimer, { passive: true });
    });

    function stopPolling() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (paidResetTick) { clearInterval(paidResetTick); paidResetTick = null; }
      state.paidResetLeft = null;
    }

    function startPolling(orderNo) {
      stopPolling();
      pollTimer = setInterval(async () => {
        try {
          const r = await fetch('/api/public/merit/orders/' + encodeURIComponent(orderNo));
          const j = await r.json();
          if (j.ok && j.data && j.data.order) {
            const ord = j.data.order;
            if (state.activeCheckout && state.activeCheckout.order.outTradeNo === orderNo) {
              state.activeCheckout.order = ord;
              if (ord.status === 'PAID') {
                stopPolling();
                loadConfig(false);
                if (state.mode === 'kiosk') {
                  state.paidResetLeft = (state.settings && state.settings.kioskAutoResetAfterPaidSeconds) || 25;
                  paidResetTick = setInterval(() => {
                    state.paidResetLeft = Math.max(0, (state.paidResetLeft || 1) - 1);
                    const cEl = document.getElementById('paidResetCountdown');
                    if (cEl) cEl.textContent = state.paidResetLeft + ' 秒后自动返回弘法利生大厅';
                    if (state.paidResetLeft <= 0) {
                      stopPolling();
                      state.activeCheckout = null;
                      state.selectedCode = '';
                      render();
                    }
                  }, 1000);
                }
                render();
              }
            }
          }
        } catch {}
      }, 1500);
    }

    async function loadConfig(rerender = true) {
      try {
        const r = await fetch('/api/public/merit/config');
        const j = await r.json();
        if (!j.ok) throw new Error(j.error || '加载失败');
        state.settings = j.data.settings;
        state.projects = j.data.projects || [];
        state.recentPaid = j.data.recentPaid || [];
        state.loading = false;
        resetIdleTimer();
        if (state.selectedCode) {
          selectProject(state.selectedCode, false);
        }
        if (rerender) render();
      } catch (err) {
        state.loading = false;
        state.error = err.message || '加载失败';
        render();
      }
    }

    function getSelectedProject() {
      return state.projects.find((p) => p.code === state.selectedCode) || null;
    }

    function getSelectedOption(proj) {
      if (!proj || !proj.options.length) return null;
      return proj.options.find((o) => o.code === state.selectedOptionCode) || proj.options[0];
    }

    function selectProject(code, doRender = true) {
      const proj = state.projects.find((p) => p.code === code);
      if (!proj) {
        state.selectedCode = '';
        if (doRender) render();
        return;
      }
      state.selectedCode = proj.code;
      const opt = proj.options[0];
      state.selectedOptionCode = opt ? opt.code : '';
      state.countStr = opt && (opt.pricingKind === 'cyclical_amount' || opt.pricingKind === 'number_amount') ? '' : '1';
      state.customYuanStr = opt && opt.pricingKind === 'custom_amount' && opt.amountPresetsFen && opt.amountPresetsFen[0]
        ? fmtYuan(opt.amountPresetsFen[0]) : '';
      state.descExpanded = false;
      state.formError = '';
      resetIdleTimer();
      if (doRender) render();
    }

    function computePreviewFen(proj, opt) {
      if (!proj || !opt) return 0;
      if (opt.pricingKind === 'fixed_amount') return opt.unitPriceFen;
      if (opt.pricingKind === 'cyclical_amount' || opt.pricingKind === 'number_amount') {
        const n = parseInt(state.countStr, 10);
        if (!Number.isFinite(n) || n <= 0) return 0;
        return opt.unitPriceFen * n;
      }
      const y = parseFloat(state.customYuanStr);
      if (!Number.isFinite(y) || y <= 0) return 0;
      return Math.round(y * 100);
    }

    function updateAmountDisplayOnly() {
      const proj = getSelectedProject();
      const opt = getSelectedOption(proj);
      const fen = computePreviewFen(proj, opt);
      const el = document.getElementById('liveAmountText');
      if (el) el.textContent = '¥ ' + fmtYuan(fen);
    }

    async function handleCreateOrder() {
      const proj = getSelectedProject();
      const opt = getSelectedOption(proj);
      if (!proj || !opt) return;
      state.formError = '';

      const payload = {
        projectCode: proj.code,
        optionCode: opt.code,
        donorName: state.donorName.trim(),
        wish: state.wish.trim(),
        phone: state.phone.trim(),
        anonymous: state.anonymous,
        source: state.mode === 'kiosk' ? 'kiosk' : 'online_test',
      };

      if (opt.pricingKind === 'cyclical_amount' || opt.pricingKind === 'number_amount') {
        const n = parseInt(state.countStr, 10);
        if (!Number.isInteger(n) || n < (opt.minCount || 1)) {
          state.formError = '请先填写持续' + opt.unitLabel + '数（至少 ' + (opt.minCount || 1) + ' ' + opt.unitLabel + '）';
          render();
          return;
        }
        payload.count = n;
      } else if (opt.pricingKind === 'custom_amount') {
        const y = parseFloat(state.customYuanStr);
        const fen = Math.round(y * 100);
        if (!Number.isFinite(fen) || fen < proj.minFen) {
          state.formError = '请输入有效随喜金额（最低 ¥' + fmtYuan(proj.minFen) + '）';
          render();
          return;
        }
        payload.customAmountFen = fen;
      }

      state.submitting = true;
      render();
      try {
        const r = await fetch('/api/public/merit/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const j = await r.json();
        if (!j.ok) throw new Error(j.error || '创建订单失败');
        state.activeCheckout = j.data;
        state.submitting = false;
        startPolling(j.data.order.outTradeNo);
        render();
      } catch (err) {
        state.submitting = false;
        state.formError = err.message || '提交失败';
        render();
      }
    }

    async function handleSimulatePay() {
      if (!state.activeCheckout) return;
      const orderNo = state.activeCheckout.order.outTradeNo;
      const btn = document.getElementById('btnSimPay');
      if (btn) { btn.disabled = true; btn.textContent = '正在执行 AES-256-GCM 回调验签…'; }
      try {
        const r = await fetch('/api/public/merit/orders/' + encodeURIComponent(orderNo) + '/test-pay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel: state.mode === 'kiosk' ? 'mobile_scan' : 'wechat_test' }),
        });
        const j = await r.json();
        if (!j.ok) throw new Error(j.error || '模拟支付失败');
        state.activeCheckout.order = j.data.order;
        stopPolling();
        loadConfig(false);
        render();
      } catch (err) {
        state.formError = err.message || '模拟支付失败';
        render();
      }
    }

    const LOTUS_ORNAMENT_SVG =
      '<svg class="plaque-ornament" viewBox="0 0 64 34" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M32 30 C25 22 18 19 10 21 C5 22 4 15 9 12 C14 9 20 13 24 18 C21 10 25 4 32 4 C39 4 43 10 40 18 C44 13 50 9 55 12 C60 15 59 22 54 21 C46 19 39 22 32 30 Z"/>' +
      '<path d="M32 10 L32 25"/>' +
      '</svg>';

    const CLOUD_LEFT_SVG =
      '<svg class="cloud-svg" viewBox="0 0 80 28" fill="currentColor" aria-hidden="true">' +
      '<path d="M4 18 C16 18 22 10 34 11 C40 11 44 6 52 6 C60 6 66 11 66 16 C66 21 60 24 53 24 C45 24 41 20 33 20 C24 20 15 22 4 18 Z" opacity="0.88"/>' +
      '</svg>';

    const CLOUD_RIGHT_SVG =
      '<svg class="cloud-svg" style="transform:scaleX(-1)" viewBox="0 0 80 28" fill="currentColor" aria-hidden="true">' +
      '<path d="M4 18 C16 18 22 10 34 11 C40 11 44 6 52 6 C60 6 66 11 66 16 C66 21 60 24 53 24 C45 24 41 20 33 20 C24 20 15 22 4 18 Z" opacity="0.88"/>' +
      '</svg>';

    function renderCheckoutModal() {
      const ck = state.activeCheckout;
      if (!ck) return '';
      const ord = ck.order;
      const isPaid = ord.status === 'PAID';
      const isTest = ck.mode === 'test';
      const tips = (state.settings && state.settings.tipsWhenSucc) || '功德无量，佛光普照，六时吉祥。';

      if (isPaid) {
        return '<div class="modal-backdrop" role="dialog" aria-modal="true" aria-label="电子功德回向单">' +
          '<div class="modal-card">' +
            '<div class="receipt-seal">圆</div>' +
            '<h2 class="modal-title">功德圆满 · 电子回向单</h2>' +
            '<p class="modal-sub">' + esc((state.settings && state.settings.templeName) || '南岭禅寺') + ' · 已通过服务端加密回调核验入账</p>' +
            '<div class="qr-amount">¥ ' + esc(ord.amountYuan) + '</div>' +
            '<div class="qr-meta">' +
              '<div><b>功德项目：</b>' + esc(ord.projectTitle) + '（' + esc(ord.optionLabel) + (ord.count > 1 ? ' × ' + ord.count + esc(ord.unitLabel) : '') + '）</div>' +
              '<div><b>功德芳名：</b>' + esc(ord.donorName) + '</div>' +
              (ord.wish ? '<div><b>祈福心愿：</b>' + esc(ord.wish) + '</div>' : '') +
              '<div><b>功德单号：</b><span style="font-family:monospace">' + esc(ord.outTradeNo) + '</span></div>' +
              '<div><b>支付流水：</b><span style="font-family:monospace">' + esc(ord.transactionId) + '</span></div>' +
              '<div><b>入账时间：</b>' + esc(fmtTime(ord.paidAt)) + '</div>' +
            '</div>' +
            '<div class="receipt-blessing">' + esc(tips) + '</div>' +
            (state.paidResetLeft !== null
              ? '<div id="paidResetCountdown" class="modal-sub">' + state.paidResetLeft + ' 秒后自动返回弘法利生大厅</div>'
              : '') +
            '<div class="modal-actions">' +
              '<button type="button" class="btn-sim-pay" data-action="finish-receipt">完成并返回弘法利生大厅</button>' +
              '<button type="button" class="btn-secondary" data-action="close-modal">继续留在当前项目</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      }

      return '<div class="modal-backdrop" role="dialog" aria-modal="true" aria-label="扫码支付引导">' +
        '<div class="modal-card">' +
          '<h2 class="modal-title">' + (state.mode === 'kiosk' ? '请用手机扫码完成随喜' : '扫码功德支付（线上测试）') + '</h2>' +
          '<p class="modal-sub">支持微信 / 支付宝 / 工行扫码 · 金额由服务端核定</p>' +
          '<div class="qr-frame">' +
            '<img src="' + esc(ck.qrSvgUrl) + '" alt="功德支付二维码" />' +
          '</div>' +
          '<div class="qr-amount">¥ ' + esc(ord.amountYuan) + '</div>' +
          '<div class="status-pulse"><span class="dot-pulse"></span><span>实时监听支付结果中，手机支付后平板自动切换回向单…</span></div>' +
          '<div class="qr-meta">' +
            '<div><b>项目：</b>' + esc(ord.projectTitle) + ' · ' + esc(ord.optionLabel) + (ord.count > 1 ? ' × ' + ord.count + esc(ord.unitLabel) : '') + '</div>' +
            '<div><b>功德主：</b>' + esc(ord.donorName) + '</div>' +
            '<div><b>单号：</b><span style="font-family:monospace">' + esc(ord.outTradeNo) + '</span></div>' +
          '</div>' +
          '<div class="modal-actions">' +
            (isTest
              ? '<button type="button" id="btnSimPay" class="btn-sim-pay" data-action="sim-pay">线上测试：模拟手机扫码支付成功</button>' +
                '<a class="btn-secondary" href="' + esc(ck.payPath) + '">在当前浏览器打开手机扫码页 →</a>'
              : '') +
            '<button type="button" class="btn-secondary" data-action="close-modal">取消并返回修改</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }

    function renderLedgerDrawer() {
      if (!state.showLedgerDrawer) return '';
      const rows = state.recentPaid || [];
      return '<div class="modal-backdrop" role="dialog" aria-modal="true" aria-label="功德芳名录">' +
        '<div class="modal-card">' +
          '<h2 class="modal-title">功德芳名录</h2>' +
          '<p class="modal-sub">最近已核验入账的随喜功德记录（手机号已脱敏）</p>' +
          '<div class="drawer-list">' +
            (rows.length === 0
              ? '<div class="modal-sub">暂无功德记录</div>'
              : rows.map((o) =>
                  '<div class="drawer-item">' +
                    '<div class="drawer-item-top"><span>' + esc(o.donorName) + ' · ' + esc(o.projectTitle) + '</span><span style="color:#9C1228">¥ ' + esc(o.amountYuan) + '</span></div>' +
                    (o.wish ? '<div class="drawer-item-sub">祈愿：' + esc(o.wish) + '</div>' : '') +
                    '<div class="drawer-item-sub">' + esc(o.optionLabel) + (o.count > 1 ? ' × ' + o.count + esc(o.unitLabel) : '') + ' · ' + esc(fmtTime(o.paidAt || o.createdAt)) + '</div>' +
                  '</div>'
                ).join('')) +
          '</div>' +
          '<button type="button" class="btn-secondary" style="width:100%" data-action="close-ledger">关闭</button>' +
        '</div>' +
      '</div>';
    }

    function renderHall() {
      const templeName = (state.settings && state.settings.templeName) || '南岭禅寺';
      const notice = (state.settings && state.settings.notice) || '';
      const isKiosk = state.mode === 'kiosk';
      return '<main class="hall-screen">' +
        '<div class="hall-topbar">' +
          '<a class="nav-pill" href="/H5/">← 返回主页</a>' +
          '<div class="nav-right">' +
            (isKiosk ? '<span id="kioskIdleBadge" class="kiosk-timer">室内平板模式</span>' : '') +
            '<button type="button" class="nav-pill" data-action="toggle-mode">' +
              (isKiosk ? '切换线上 H5 模式' : '切换室内平板模式') +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div class="hall-plaque-wrap">' +
          '<div class="hall-plaque">弘法利生</div>' +
        '</div>' +
        '<div class="plaque-grid" role="list" aria-label="弘法利生功德项目">' +
          state.projects.map((p) =>
            '<button type="button" class="merit-plaque" role="listitem" data-select-project="' + esc(p.code) + '" aria-label="' + esc(p.title) + '">' +
              '<span class="plaque-dot" aria-hidden="true"></span>' +
              '<span class="plaque-text">' + esc(p.title) + '</span>' +
              LOTUS_ORNAMENT_SVG +
            '</button>'
          ).join('') +
        '</div>' +
        '<div class="hall-footer-note">' +
          esc(templeName) + ' · ' + esc(notice) +
        '</div>' +
        '<button type="button" class="lotus-fab" data-action="open-ledger" aria-label="查看功德芳名录">' +
          '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3c1.8 2.8 2.8 5.2 2.8 7.5 0 2.5-1.2 4.3-2.8 5.5-1.6-1.2-2.8-3-2.8-5.5C9.2 8.2 10.2 5.8 12 3zm-6.5 6.8c2.6.8 4.4 2.5 5.4 5-2.6.5-5-.3-6.6-2-.8-.9-1.2-1.9-1.3-3 .8-.2 1.7-.2 2.5 0zm13 0c.8-.2 1.7-.2 2.5 0-.1 1.1-.5 2.1-1.3 3-1.6 1.7-4 2.5-6.6 2 1-2.5 2.8-4.2 5.4-5zM4 17.5c2.7-.2 5.3.4 8 2 2.7-1.6 5.3-2.2 8-2-1.4 2.2-4.4 3.5-8 3.5s-6.6-1.3-8-3.5z"/></svg>' +
          '<span>功德芳名</span>' +
        '</button>' +
      '</main>' + renderCheckoutModal() + renderLedgerDrawer();
    }

    function renderDetail() {
      const proj = getSelectedProject();
      if (!proj) return renderHall();
      const opt = getSelectedOption(proj);
      const previewFen = computePreviewFen(proj, opt);
      const isCountBased = opt && (opt.pricingKind === 'cyclical_amount' || opt.pricingKind === 'number_amount');
      const isCustom = opt && opt.pricingKind === 'custom_amount';
      const isKiosk = state.mode === 'kiosk';

      return '<main class="detail-screen">' +
        '<div class="detail-hero">' +
          '<img src="/merit/assets/buddha_lamp_header.jpg" alt="佛前供灯祈福" />' +
          '<button type="button" class="detail-back-btn" data-action="back-hall">返回</button>' +
          '<div class="detail-top-right">' +
            (isKiosk ? '<span id="kioskIdleBadge" class="detail-mode-tag">平板空闲 ' + state.idleSecondsLeft + 's 返回</span>' : '<span class="detail-mode-tag">' + (state.settings && state.settings.mode === 'test' ? '线上测试模式' : '正式收款模式') + '</span>') +
          '</div>' +
        '</div>' +
        '<div class="detail-card-wrap">' +
          '<section class="detail-card">' +
            '<div class="card-title-row">' +
              CLOUD_LEFT_SVG +
              '<h1>' + esc(proj.title) + '</h1>' +
              CLOUD_RIGHT_SVG +
            '</div>' +

            '<div class="desc-box">' +
              '<p class="desc-text ' + (state.descExpanded ? '' : 'is-clamped') + '">' + esc(proj.description) + '</p>' +
              '<button type="button" class="desc-toggle" data-action="toggle-desc" aria-expanded="' + (state.descExpanded ? 'true' : 'false') + '">' +
                (state.descExpanded ? '收起说明 ▲' : '展开全部说明 ⌄') +
              '</button>' +
            '</div>' +

            '<div class="option-list" role="radiogroup" aria-label="供养方式">' +
              proj.options.map((o) => {
                const active = opt && o.code === opt.code;
                return '<button type="button" role="radio" aria-checked="' + (active ? 'true' : 'false') + '" class="option-radio ' + (active ? 'is-active' : '') + '" data-select-option="' + esc(o.code) + '">' +
                  '<span class="radio-dot" aria-hidden="true"></span>' +
                  '<span>' + esc(o.label) + '</span>' +
                '</button>';
              }).join('') +
            '</div>' +

            (isCountBased
              ? '<div class="duration-row">' +
                  '<label class="duration-label" for="meritCountInput">' + (opt.pricingKind === 'cyclical_amount' ? '持续时间' : '供养数量') + '</label>' +
                  '<input id="meritCountInput" class="duration-input" type="number" inputmode="numeric" min="' + (opt.minCount || 1) + '" max="' + (opt.maxCount || 3650) + '" placeholder="请输入" value="' + esc(state.countStr) + '" />' +
                  '<span class="duration-unit">' + esc(opt.unitLabel) + '</span>' +
                '</div>' +
                (opt.presets && opt.presets.length
                  ? '<div class="preset-row">' +
                      opt.presets.map((n) =>
                        '<button type="button" class="preset-btn ' + (String(n) === String(state.countStr) ? 'is-active' : '') + '" data-preset-count="' + n + '">' + n + ' ' + esc(opt.unitLabel) + '</button>'
                      ).join('') +
                    '</div>'
                  : '')
              : '') +

            (isCustom
              ? '<div class="duration-row">' +
                  '<label class="duration-label" for="meritCustomYuan">随喜金额</label>' +
                  '<input id="meritCustomYuan" class="duration-input" type="number" inputmode="decimal" min="1" step="1" placeholder="请输入金额" value="' + esc(state.customYuanStr) + '" />' +
                  '<span class="duration-unit">元</span>' +
                '</div>' +
                (opt.amountPresetsFen && opt.amountPresetsFen.length
                  ? '<div class="preset-row">' +
                      opt.amountPresetsFen.map((fen) => {
                        const y = fmtYuan(fen);
                        return '<button type="button" class="preset-btn ' + (y === String(state.customYuanStr) ? 'is-active' : '') + '" data-preset-yuan="' + esc(y) + '">¥ ' + esc(y) + '</button>';
                      }).join('') +
                    '</div>'
                  : '')
              : '') +

            '<div class="amount-box">' +
              '<span class="amount-label">功德金额</span>' +
              '<span id="liveAmountText" class="amount-value">¥ ' + esc(fmtYuan(previewFen)) + '</span>' +
            '</div>' +

            '<div class="donor-grid">' +
              '<div class="field-group">' +
                '<label for="donorNameInput">功德主姓名 / 阖家（选填）</label>' +
                '<input id="donorNameInput" type="text" maxlength="40" placeholder="如：林清远阖家（留空记为十方善信）" value="' + esc(state.donorName) + '"' + (state.anonymous ? ' disabled' : '') + ' />' +
              '</div>' +
              '<div class="field-group">' +
                '<label for="donorPhoneInput">回执手机号（选填，不公开展示）</label>' +
                '<input id="donorPhoneInput" type="tel" maxlength="20" placeholder="便于客堂核实回向单" value="' + esc(state.phone) + '" />' +
              '</div>' +
              '<div class="field-group field-full">' +
                '<label for="donorWishInput">祈福心愿 / 回向文（选填）</label>' +
                '<input id="donorWishInput" type="text" maxlength="200" placeholder="如：祈愿父母安康、学业有成、阖家平安吉祥" value="' + esc(state.wish) + '" />' +
              '</div>' +
            '</div>' +

            '<label class="anon-row">' +
              '<input id="anonCheck" type="checkbox"' + (state.anonymous ? ' checked' : '') + ' />' +
              '<span>匿名随喜（芳名录显示为「十方善信」）</span>' +
            '</label>' +

            (state.formError ? '<div class="error-banner" role="alert">' + esc(state.formError) + '</div>' : '') +

            '<button type="button" class="donate-btn" data-action="donate"' + (state.submitting ? ' disabled' : '') + '>' +
              (state.submitting ? '正在生成支付码…' : '捐 赠') +
            '</button>' +
          '</section>' +
        '</div>' +
      '</main>' + renderCheckoutModal();
    }

    function render() {
      const root = document.getElementById('root');
      if (state.loading) {
        root.innerHTML = '<div class="hall-screen" style="justify-content:center;color:#FCE2B3;font-size:16px">正在载入弘法利生功德殿…</div>';
        return;
      }
      if (state.error) {
        root.innerHTML = '<div class="hall-screen" style="justify-content:center;color:#FCE2B3;gap:14px"><div>加载失败：' + esc(state.error) + '</div><button type="button" class="nav-pill" data-action="reload">重新加载</button></div>';
        return;
      }
      root.innerHTML = state.selectedCode ? renderDetail() : renderHall();
    }

    document.addEventListener('click', (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;

      const projBtn = target.closest('[data-select-project]');
      if (projBtn) {
        selectProject(projBtn.getAttribute('data-select-project'));
        return;
      }

      const optBtn = target.closest('[data-select-option]');
      if (optBtn) {
        state.selectedOptionCode = optBtn.getAttribute('data-select-option');
        state.formError = '';
        render();
        return;
      }

      const presetCount = target.closest('[data-preset-count]');
      if (presetCount) {
        state.countStr = presetCount.getAttribute('data-preset-count');
        state.formError = '';
        render();
        return;
      }

      const presetYuan = target.closest('[data-preset-yuan]');
      if (presetYuan) {
        state.customYuanStr = presetYuan.getAttribute('data-preset-yuan');
        state.formError = '';
        render();
        return;
      }

      const actEl = target.closest('[data-action]');
      if (!actEl) return;
      const act = actEl.getAttribute('data-action');
      if (act === 'back-hall') {
        stopPolling();
        state.selectedCode = '';
        state.formError = '';
        render();
      } else if (act === 'toggle-desc') {
        state.descExpanded = !state.descExpanded;
        render();
      } else if (act === 'toggle-mode') {
        state.mode = state.mode === 'kiosk' ? 'online' : 'kiosk';
        resetIdleTimer();
        render();
      } else if (act === 'donate') {
        handleCreateOrder();
      } else if (act === 'sim-pay') {
        handleSimulatePay();
      } else if (act === 'close-modal') {
        stopPolling();
        state.activeCheckout = null;
        render();
      } else if (act === 'finish-receipt') {
        stopPolling();
        state.activeCheckout = null;
        state.selectedCode = '';
        state.donorName = '';
        state.wish = '';
        state.phone = '';
        render();
      } else if (act === 'open-ledger') {
        state.showLedgerDrawer = true;
        render();
      } else if (act === 'close-ledger') {
        state.showLedgerDrawer = false;
        render();
      } else if (act === 'reload') {
        state.loading = true;
        state.error = '';
        render();
        loadConfig(true);
      }
    });

    document.addEventListener('input', (e) => {
      const el = e.target;
      if (!(el instanceof HTMLInputElement)) return;
      if (el.id === 'meritCountInput') {
        state.countStr = el.value;
        updateAmountDisplayOnly();
      } else if (el.id === 'meritCustomYuan') {
        state.customYuanStr = el.value;
        updateAmountDisplayOnly();
      } else if (el.id === 'donorNameInput') {
        state.donorName = el.value;
      } else if (el.id === 'donorPhoneInput') {
        state.phone = el.value;
      } else if (el.id === 'donorWishInput') {
        state.wish = el.value;
      }
    });

    document.addEventListener('change', (e) => {
      const el = e.target;
      if (el instanceof HTMLInputElement && el.id === 'anonCheck') {
        state.anonymous = el.checked;
        render();
      }
    });

    startIdleWatcher();
    loadConfig(true);
  })();
  </script>
</body>
</html>`
}

/**
 * Renders the mobile-first QR scan checkout page at `/merit/pay/:orderNo`.
 * Opened on a visitor's phone after scanning the indoor tablet's QR code.
 */
export function renderMeritMobilePayHtml(orderNo: string): string {
  const safeOrderNo = orderNo.replace(/[^a-zA-Z0-9_-]/g, '')
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover" />
  <title>功德收银台 · 南岭禅寺</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Serif SC", sans-serif;
      background: #F6E6CC;
      color: #3D2212;
      padding: 18px 16px 40px;
    }
    .shell {
      max-width: 440px;
      margin: 0 auto;
    }
    .brand-bar {
      display: flex; align-items: center; justify-content: space-between;
      margin-bottom: 14px;
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .seal {
      width: 32px; height: 32px; border-radius: 8px;
      background: #A4152D; color: #FDE5BC;
      font-family: "Songti SC", serif; font-weight: 700; font-size: 16px;
      display: flex; align-items: center; justify-content: center;
    }
    .card {
      background: #FFFDF8;
      border: 2px solid #DFCCA9;
      border-radius: 12px;
      padding: 22px 20px;
      box-shadow: 0 10px 26px rgba(92, 62, 24, 0.12);
    }
    .kicker { font-size: 12px; color: #9C1228; font-weight: 600; letter-spacing: 0.08em; }
    .title {
      font-family: "Songti SC", serif;
      font-size: 22px; font-weight: 700; margin: 6px 0 14px; color: #5C3812;
    }
    .amount-block {
      background: #FAF2E4; border: 1px solid #EFE0C7; border-radius: 8px;
      padding: 14px; text-align: center; margin-bottom: 16px;
    }
    .amount-block .lbl { font-size: 12px; color: #7D5E3C; }
    .amount-block .val { font-size: 34px; font-weight: 700; color: #9C1228; font-variant-numeric: tabular-nums; margin-top: 2px; }
    .rows { display: grid; gap: 8px; font-size: 13.5px; color: #5C4938; margin-bottom: 18px; }
    .row { display: flex; justify-content: space-between; gap: 12px; border-bottom: 1px dashed #EFE2CC; padding-bottom: 7px; }
    .row b { color: #3D2212; font-weight: 600; text-align: right; }
    .pay-btn {
      width: 100%; min-height: 50px; border: none; border-radius: 10px;
      background: #07C160; color: #fff; font-size: 16px; font-weight: 700;
      cursor: pointer; margin-bottom: 10px;
    }
    .pay-btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .icbc-btn {
      width: 100%; min-height: 46px; border: 1.5px solid #B41231; border-radius: 10px;
      background: #FFFDF8; color: #B41231; font-size: 14.5px; font-weight: 600;
      cursor: pointer; margin-bottom: 10px;
    }
    .back-link {
      display: block; text-align: center; margin-top: 12px;
      color: #7D5324; font-size: 13px; text-decoration: none;
    }
    .paid-box {
      background: #E8F5EE; border: 1px solid #A8D7BE; color: #1F5B3F;
      border-radius: 10px; padding: 14px; text-align: center; margin-bottom: 14px;
    }
    .paid-box h3 { margin: 0 0 4px; font-family: "Songti SC", serif; font-size: 19px; }
    .note { font-size: 12px; color: #8A6D4C; line-height: 1.6; text-align: center; margin-top: 12px; }
  </style>
</head>
<body>
  <div class="shell">
    <div class="brand-bar">
      <div class="brand">
        <div class="seal">南</div>
        <div>
          <div style="font-weight:700;font-size:15px">南岭禅寺 · 功德收银台</div>
          <div style="font-size:11.5px;color:#7A5C43">室内平板扫码支付落地页</div>
        </div>
      </div>
    </div>
    <div id="box" class="card">正在核对订单信息…</div>
  </div>
  <script>
  (function () {
    // 订单号优先从 URL 路径读取，便于页面静态化后由 Rust 网关伺服同一份 HTML；
    // 保留渲染期注入值作为兜底（Node 服务直出与历史链接仍可用）。
    const pathOrder = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');
    const orderNo = pathOrder || ${JSON.stringify(safeOrderNo)};
    const esc = (s) => String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

    async function load() {
      const box = document.getElementById('box');
      try {
        const r = await fetch('/api/public/merit/orders/' + encodeURIComponent(orderNo));
        const j = await r.json();
        if (!j.ok) throw new Error(j.error || '订单不存在');
        const o = j.data.order;
        const isPaid = o.status === 'PAID';
        const isTest = j.data.mode === 'test';
        box.innerHTML =
          '<div class="kicker">' + esc(j.data.templeName || '南岭禅寺') + ' · 弘法利生</div>' +
          '<div class="title">' + esc(o.projectTitle) + '</div>' +
          '<div class="amount-block"><div class="lbl">服务端核定功德金额</div><div class="val">¥ ' + esc(o.amountYuan) + '</div></div>' +
          (isPaid
            ? '<div class="paid-box"><h3>功德圆满 · 支付成功</h3><div>平板大屏已同步展示电子功德回向单</div></div>'
            : '') +
          '<div class="rows">' +
            '<div class="row"><span>供养档位</span><b>' + esc(o.optionLabel) + (o.count > 1 ? ' × ' + o.count + esc(o.unitLabel) : '') + '</b></div>' +
            '<div class="row"><span>功德芳名</span><b>' + esc(o.donorName) + '</b></div>' +
            (o.wish ? '<div class="row"><span>祈福心愿</span><b>' + esc(o.wish) + '</b></div>' : '') +
            '<div class="row"><span>功德单号</span><b style="font-family:monospace">' + esc(o.outTradeNo) + '</b></div>' +
            '<div class="row"><span>当前状态</span><b>' + (isPaid ? '已入账' : o.status === 'REFUND' ? '已退款' : '待支付') + '</b></div>' +
          '</div>' +
          (!isPaid && isTest
            ? '<button type="button" id="wxBtn" class="pay-btn">微信支付 ¥ ' + esc(o.amountYuan) + '（测试模式）</button>' +
              '<button type="button" id="icbcBtn" class="icbc-btn">工行聚合码支付 ¥ ' + esc(o.amountYuan) + '（测试模式）</button>'
            : '') +
          '<a class="back-link" href="/merit/">返回弘法利生大厅</a>' +
          '<div class="note">' + esc(isPaid ? (j.data.tipsWhenSucc || '') : '点击确认支付后，后端将执行 AES-256-GCM 加密回调与金额核对，并立即通知室内平板显示回向单。') + '</div>';

        const trigger = async (channel) => {
          const b1 = document.getElementById('wxBtn');
          const b2 = document.getElementById('icbcBtn');
          if (b1) b1.disabled = true;
          if (b2) b2.disabled = true;
          const resp = await fetch('/api/public/merit/orders/' + encodeURIComponent(orderNo) + '/test-pay', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ channel }),
          });
          const resj = await resp.json();
          if (!resj.ok) {
            box.insertAdjacentHTML('afterbegin', '<div style="color:#A4152D;margin-bottom:10px">' + esc(resj.error || '支付失败') + '</div>');
          }
          load();
        };
        const wxBtn = document.getElementById('wxBtn');
        if (wxBtn) wxBtn.onclick = () => trigger('mobile_scan');
        const icbcBtn = document.getElementById('icbcBtn');
        if (icbcBtn) icbcBtn.onclick = () => trigger('icbc_test');
      } catch (err) {
        box.innerHTML = '<div style="color:#A4152D">加载订单失败：' + esc(err.message) + '</div><a class="back-link" href="/merit/">返回弘法利生大厅</a>';
      }
    }
    load();
  })();
  </script>
</body>
</html>`
}
