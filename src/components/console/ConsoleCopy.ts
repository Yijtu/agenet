/**
 * Console-local bilingual copy (node #6 / US-005).
 *
 * Wording that already lives in the shared dictionary is read through `t()`;
 * this module only carries console-specific microcopy so the shared i18n
 * file stays untouched.
 */

import type { Lang } from '../../core/i18n.ts';

const zh = {
  eyebrow: '03 · 控制台',
  title: '收件箱、隐私与 Karma 账本',
  lede: '一句话批准合成目标，调节空闲节点边界，审计每一笔积分。',

  inboxHint: '选择任意一行即可预览',
  toastApproved: '已批准「{title}」· 目标已进入执行',
  toastDismissed: '已忽略「{title}」',
  toastUndone: '已撤销上一步操作',
  toastUndoUnavailable: '撤销已不可用，变更已保留',
  toastReset: '演示数据已重置',

  imTitle: 'IM 一行摘要预览',
  noMobileApp: '无需安装手机 App',
  channelGroup: '通知渠道',
  channelFeishu: '飞书',
  channelTelegram: 'Telegram',
  channelDiscord: 'Discord',
  pickProposal: '预览提案',
  botName: 'agenet.si',
  now: '刚刚',
  windowAria: 'IM 摘要预览 · {channel}',
  emptyPreviewTitle: '暂无可预览摘要',
  emptyPreviewHint: '新的合成目标会在这里以一句话直达你的 IM。',

  agentsTitle: '我的已连接节点',
  agentsEmpty: '还没有连接自有节点。',
  workerToggleAria: '在线开关',
  localDevice: '本机',
  communitySummary: '{online}/{total} 节点在线 · {capacity} cr/day 在线额度',

  ledgerEntries: '{count} 条记录',
} as const;

const en = {
  eyebrow: '03 · Console',
  title: 'Inbox, privacy & Karma ledger',
  lede: 'Approve synthesized goals in one line, tune idle worker boundaries, audit every credit.',

  inboxHint: 'Select a row to preview',
  toastApproved: 'Approved · {title} is running',
  toastDismissed: 'Dismissed · {title}',
  toastUndone: 'Last inbox action undone',
  toastUndoUnavailable: 'Undo is no longer available; the change is kept',
  toastReset: 'Demo state restored to seed',

  imTitle: 'IM one-line recap preview',
  noMobileApp: 'No mobile app needed',
  channelGroup: 'Notify channel',
  channelFeishu: 'Feishu',
  channelTelegram: 'Telegram',
  channelDiscord: 'Discord',
  pickProposal: 'Preview',
  botName: 'agenet.si',
  now: 'now',
  windowAria: 'IM recap preview · {channel}',
  emptyPreviewTitle: 'No recap to preview',
  emptyPreviewHint: 'New synthesized goals will arrive here as a single line in your IM.',

  agentsTitle: 'My connected agents',
  agentsEmpty: 'No connected workers yet.',
  workerToggleAria: 'online switch',
  localDevice: 'Local device',
  communitySummary: '{online}/{total} nodes online · {capacity} cr/day capacity',

  ledgerEntries: '{count} entries',
} as const satisfies Record<keyof typeof zh, string>;

export const CONSOLE_COPY = { zh, en } as const;

export type ConsoleCopy = (typeof CONSOLE_COPY)[Lang];

/** Fill `{name}` placeholders in a local copy template. */
export function fillTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}
