// Sharing a link: the system share sheet where there is one, else copied to the clipboard.
import { toast } from './toast.js';

/** Resolves true once shared or copied, false when closed or not possible. */
export async function shareLink({ title, text, url, copy = url, copied = 'Link kopiert' }) {
  try {
    // The link goes inside the text: given apart, iOS "Kopieren" copies only the text (apps still show it as a link).
    if (navigator.share) {
      await navigator.share(text ? { title, text: `${text}\n${url}` } : { title, url });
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
