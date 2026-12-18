// Sharing a link: the system share sheet where there is one, else copied to the clipboard.
import { toast } from './toast.js';

export async function shareLink({ title, text, url }) {
  try {
    if (navigator.share) return await navigator.share({ title, url, ...(text ? { text } : {}) });
  } catch (err) {
    if (err?.name === 'AbortError') return; // closed by the user
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link kopiert');
  } catch {
    toast('Teilen nicht möglich', { error: true });
  }
}
