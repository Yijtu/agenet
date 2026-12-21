/**
 * Clipboard helper for the Explore artifact drawer.
 *
 * Prefers the async Clipboard API and falls back to a hidden textarea plus
 * `execCommand('copy')` for browsers or permissions where the API is blocked.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined') {
      const clipboard = navigator.clipboard;
      if (clipboard && typeof clipboard.writeText === 'function') {
        await clipboard.writeText(text);
        return true;
      }
    }
  } catch {
    /* permission denied or insecure context: fall through to the textarea fallback */
  }

  try {
    if (typeof document === 'undefined') return false;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '0';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();
    const copied = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    textarea.remove();
    return copied;
  } catch {
    return false;
  }
}
