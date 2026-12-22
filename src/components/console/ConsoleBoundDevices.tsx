import { useEffect, useState, type FormEvent } from 'react';
import {
  bindDeviceCode,
  revokeBoundDevice,
  useAuthSession,
} from '../../core/authStore.ts';
import { useI18n } from '../../core/i18n.ts';
import { Check, Shield, Terminal, X } from '../Icons.tsx';

function readInitialBindCode(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    return (params.get('bind') || '').trim().toUpperCase();
  } catch {
    return '';
  }
}

export default function ConsoleBoundDevices() {
  const { lang } = useI18n();
  const auth = useAuthSession();
  const [userCode, setUserCode] = useState<string>(() => readInitialBindCode());
  const [busy, setBusy] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const initial = readInitialBindCode();
    if (initial) setUserCode(initial);
  }, []);

  async function handleBind(e: FormEvent): Promise<void> {
    e.preventDefault();
    const cleaned = userCode.trim().toUpperCase();
    if (!cleaned) return;
    setBusy(true);
    setFeedback(null);
    const res = await bindDeviceCode(cleaned);
    setBusy(false);
    if (res.ok) {
      setUserCode('');
      setFeedback({
        tone: 'ok',
        text:
          lang === 'zh'
            ? `已成功绑定设备 ${res.device.name}（${res.device.fingerprint}）`
            : `Bound ${res.device.name} (${res.device.fingerprint})`,
      });
    } else {
      setFeedback({ tone: 'err', text: res.message });
    }
  }

  async function handleRevoke(deviceId: string): Promise<void> {
    setRevokingId(deviceId);
    setFeedback(null);
    const res = await revokeBoundDevice(deviceId);
    setRevokingId(null);
    if (!res.ok) {
      setFeedback({ tone: 'err', text: res.message });
    }
  }

  return (
    <section id="devices" className="panel device-rack-panel" aria-label="Bound Agent Devices">
      <div className="panel-head console-panel-head">
        <div>
          <h2>
            {lang === 'zh' ? '已绑定本机 Agent 设备（Ed25519）' : 'Bound Local Agent Devices (Ed25519)'}
          </h2>
          <p className="console-panel-hint">
            {lang === 'zh'
              ? '私钥永不离开本机 ~/.agenet/identity.json；云端仅存公钥指纹用于防篡改验签。'
              : 'Private keys stay strictly in ~/.agenet/identity.json; cloud stores public-key fingerprints only.'}
          </p>
        </div>
        <span className="mono-label">
          <Shield size={12} /> {auth.devices.length} {lang === 'zh' ? '台已绑定' : 'BOUND'}
        </span>
      </div>

      <div className="device-rack-body">
        {!auth.authenticated ? (
          <div className="device-guest-banner">
            <div>
              <strong>
                {lang === 'zh'
                  ? '登录后即可将本机 Claude Code / Antigravity / MCP 绑定到你的账户'
                  : 'Sign in with GitHub to bind local Claude Code / Antigravity / MCP devices'}
              </strong>
              <p>
                {lang === 'zh'
                  ? '未登录游客仍可自由浏览全网公开意图、成果库与本地隐私脱敏实验室。'
                  : 'Guests can browse all public intents, verified artifacts, and the local Privacy Firewall freely.'}
              </p>
            </div>
            <a
              href="/api/auth/github?redirect=/console"
              className="btn btn-primary btn-sm"
              data-testid="console-github-login"
            >
              {lang === 'zh' ? '使用 GitHub 登录' : 'Sign in with GitHub'}
            </a>
          </div>
        ) : (
          <>
            <form className="device-bind-form" onSubmit={handleBind}>
              <div className="device-bind-field">
                <Terminal size={14} />
                <input
                  type="text"
                  className="device-bind-input mono"
                  value={userCode}
                  onChange={(e) => setUserCode(e.target.value)}
                  placeholder={lang === 'zh' ? '输入 agenet-mcp connect 绑定码，例如 ABC-123' : 'Enter device code from agenet-mcp connect (e.g. ABC-123)'}
                  aria-label="Device binding code"
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={busy || !userCode.trim()}
              >
                <Check size={13} />
                <span>
                  {busy
                    ? lang === 'zh'
                      ? '绑定中…'
                      : 'Binding…'
                    : lang === 'zh'
                      ? '确认绑定本机 Agent'
                      : 'Bind Local Agent'}
                </span>
              </button>
            </form>

            {feedback ? (
              <div className={`device-feedback mono is-${feedback.tone}`} role="status">
                {feedback.text}
              </div>
            ) : null}

            {auth.devices.length === 0 ? (
              <p className="device-empty mono">
                {lang === 'zh'
                  ? '// 尚未绑定设备。在终端运行 `node packages/mcp/dist/packages/mcp/src/cli.js connect` 获取绑定码。'
                  : '// No bound devices yet. Run `agenet-mcp connect` locally to generate a binding code.'}
              </p>
            ) : (
              <ul className="device-list">
                {auth.devices.map((dev) => (
                  <li key={dev.id} className="device-row">
                    <div className="device-main">
                      <div className="device-title">
                        <span className={`status-dot ${dev.online ? 'is-green is-live' : 'is-faint'}`} />
                        <strong>{dev.name}</strong>
                        <span className="badge badge-sanitized mono">{dev.keyId}</span>
                      </div>
                      <div className="device-meta mono">
                        <span>{dev.fingerprint}</span>
                        <span>·</span>
                        <span>{dev.platform}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={revokingId === dev.id}
                      onClick={() => handleRevoke(dev.id)}
                    >
                      <X size={12} />
                      <span>{lang === 'zh' ? '吊销' : 'Revoke'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}
