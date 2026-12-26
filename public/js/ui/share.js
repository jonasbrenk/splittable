// Sharing a link: the system share sheet where there is one, else copied to the clipboard.
import { toast } from './toast.js';

/**
 * Without `text` only the link itself goes out, so "Kopieren" in the share sheet gives just the link.
 * Resolves true once shared or copied, false when closed or not possible.
 */
export async function shareLink({ text, url, copy = url, copied = 'Link kopiert' }) {
  try {
    // With a text the link goes inside the text: given apart, iOS "Kopieren" copies only the text (apps still show it as a link).
    if (navigator.share) {
      await navigator.share(text ? { text: `${text}\n${url}` } : { url });
      return true;
    }
  } catch (err) {
    if (err?.name === 'AbortError') return false; // closed by the user
  }
  try {
    await navigator.clipboard.writeText(copy);
    toast(copied);
    return true;
  } catch {
    toast('Teilen nicht möglich', { error: true });
    return false;
  }
}
