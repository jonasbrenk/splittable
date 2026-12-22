// Sharing a link: the system share sheet where there is one, else copied to the clipboard.
import { toast } from './toast.js';

export async function shareLink({ title, text, url, copy = url, copied = 'Link kopiert' }) {
  try {
    if (navigator.share) return await navigator.share({ title, text, url });
  } catch (err) {
    if (err?.name === 'AbortError') return; // closed by the user
  }
  try {
    await navigator.clipboard.writeText(copy);
    toast(copied);
  } catch {
    toast('Teilen nicht möglich', { error: true });
  }
}
