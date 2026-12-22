import { useEffect, useState, type FormEvent } from 'react';
import { useAuthSession } from '../../core/authStore.ts';
import { useI18n } from '../../core/i18n.ts';
import type { WebhookChannel, WebhookEventKind } from '../../core/types.ts';
import { Check, Play } from '../Icons.tsx';

interface SavedWebhook {
  id: string;
  channel: WebhookChannel;
  maskedUrl: string;
  enabled: boolean;
  notifyOn: WebhookEventKind[];
  lastDeliveredAt?: string;
  lastError?: string;
}

export default function ConsoleWebhookConfig() {
  const { lang } = useI18n();
  const auth = useAuthSession();

  const [channel, setChannel] = useState<WebhookChannel>('feishu');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [notifyPooled, setNotifyPooled] = useState(true);
  const [notifyEmergent, setNotifyEmergent] = useState(true);
  const [savedList, setSavedList] = useState<SavedWebhook[]>([]);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!auth.authenticated) {
      setSavedList([]);
      return;
    }
    void fetch('/api/webhooks', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { webhooks?: SavedWebhook[] } | null) => {
        if (data?.webhooks) setSavedList(data.webhooks);
      })
      .catch(() => {
        /* ignore */
      });
  }, [auth.authenticated]);

  const currentSaved = savedList.find((w) => w.channel === channel) ?? null;

  async function handleSave(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!webhookUrl.trim()) return;
    setSaving(true);
    setFeedback(null);
    const notifyOn: WebhookEventKind[] = [];
    if (notifyPooled) notifyOn.push('pooled');
    if (notifyEmergent) notifyOn.push('emergent');

    try {
      const res = await fetch('/api/webhooks', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, webhookUrl: webhookUrl.trim(), enabled: true, notifyOn }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        webhook?: SavedWebhook;
        error?: { message?: string };
      };
      if (!res.ok || !data.ok || !data.webhook) {
        setFeedback({ tone: 'err', text: data.error?.message || `HTTP ${res.status}` });
      } else {
        setSavedList((prev) => [data.webhook!, ...prev.filter((w) => w.channel !== channel)]);
        setFeedback({
          tone: 'ok',
          text:
            lang === 'zh'
              ? `已保存 ${channel.toUpperCase()} Webhook（${data.webhook.maskedUrl}）`
              : `Saved ${channel.toUpperCase()} webhook (${data.webhook.maskedUrl})`,
        });
      }
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(): Promise<void> {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/webhooks/test', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel,
          webhookUrl: webhookUrl.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !data.ok) {
        setFeedback({ tone: 'err', text: data.error?.message || `HTTP ${res.status}` });
      } else {
        setFeedback({
          tone: 'ok',
          text:
            lang === 'zh'
              ? `✓ 已向 ${channel.toUpperCase()} 发送一句话测试审批卡片，请查收群消息。`
              : `✓ Sent a one-line approval test card to ${channel.toUpperCase()}.`,
        });
      }
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  }

  return (
    <section className="panel device-rack-panel" aria-label="IM Webhook Settings">
      <div className="panel-head console-panel-head">
        <div>
          <h2>
            {lang === 'zh' ? '飞书 / Telegram 一句话审批 Webhook' : 'Feishu / Telegram One-Line Approval Webhook'}
          </h2>
          <p className="console-panel-hint">
            {lang === 'zh'
              ? '最小注意力原则：命中协同共算或互补涌现时，异步推送一句话卡片，点一下即批准执行。'
              : 'Minimal attention: receive one calm recap card with one-tap approve/dismiss links.'}
          </p>
        </div>
        <span className="mono-label">
          {savedList.length} {lang === 'zh' ? '个通道已配置' : 'CONFIGURED'}
        </span>
      </div>

      <div className="device-rack-body">
        {!auth.authenticated ? (
          <p className="device-empty mono">
            {lang === 'zh'
              ? '// 使用 GitHub 登录后可在此绑定飞书自定义机器人 / Telegram / Discord Webhook 并一键发送测试卡片。'
              : '// Sign in with GitHub to configure your Feishu, Telegram, or Discord approval webhook.'}
          </p>
        ) : (
          <>
            <div className="wh-channel-row">
              {(['feishu', 'telegram', 'discord'] as const).map((ch) => (
                <button
                  key={ch}
                  type="button"
                  className={`pill mono${channel === ch ? ' is-active' : ''}`}
                  onClick={() => {
                    setChannel(ch);
                    setFeedback(null);
                  }}
                >
                  {ch === 'feishu' ? (lang === 'zh' ? '飞书机器人' : 'Feishu Bot') : ch.toUpperCase()}
                </button>
              ))}
            </div>

            <form className="device-bind-form" onSubmit={handleSave}>
              <div className="device-bind-field">
                <input
                  type="url"
                  className="device-bind-input mono"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder={
                    channel === 'feishu'
                      ? 'https://open.feishu.cn/open-apis/bot/v2/hook/...'
                      : channel === 'telegram'
                        ? 'https://api.telegram.org/bot<TOKEN>/sendMessage?chat_id=...'
                        : 'https://discord.com/api/webhooks/...'
                  }
                  aria-label="Webhook URL"
                />
              </div>

              <button type="submit" className="btn btn-primary btn-sm" disabled={saving || !webhookUrl.trim()}>
                <Check size={13} />
                <span>{saving ? (lang === 'zh' ? '保存中…' : 'Saving…') : lang === 'zh' ? '保存配置' : 'Save'}</span>
              </button>

              <button
                type="button"
                className="btn btn-sm"
                disabled={testing || (!webhookUrl.trim() && !currentSaved)}
                onClick={handleTest}
              >
                <Play size={12} />
                <span>{testing ? (lang === 'zh' ? '发送中…' : 'Sending…') : lang === 'zh' ? '发送测试卡片' : 'Send Test Card'}</span>
              </button>
            </form>

            <div className="wh-triggers mono">
              <label>
                <input
                  type="checkbox"
                  checked={notifyPooled}
                  onChange={(e) => setNotifyPooled(e.target.checked)}
                />
                <span>{lang === 'zh' ? '共算合并通知' : 'Co-compute pooled'}</span>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={notifyEmergent}
                  onChange={(e) => setNotifyEmergent(e.target.checked)}
                />
                <span>{lang === 'zh' ? '互补涌现通知' : 'Emergent synthesis'}</span>
              </label>
              {currentSaved ? (
                <span className="wh-saved-tag">
                  {lang === 'zh' ? '当前已存：' : 'Saved: '}
                  {currentSaved.maskedUrl}
                </span>
              ) : null}
            </div>

            {feedback ? (
              <div className={`device-feedback mono is-${feedback.tone}`} role="status">
                {feedback.text}
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
