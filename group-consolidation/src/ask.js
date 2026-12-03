// Ask Claude about the figures on a page. Needs an Anthropic API key: the ANTHROPIC_API_KEY environment variable,
// or one saved on the page (kept in the data folder, never sent anywhere except to Anthropic).
import { dataPath, readJson, writeJson } from './store.js';

const FILE = dataPath('ai.json');
const BASE = process.env.ANTHROPIC_API_BASE || 'https://api.anthropic.com';
export const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';

export const getKey = () => process.env.ANTHROPIC_API_KEY || readJson(FILE, {}).key || '';
export const saveKey = (key) => writeJson(FILE, { key: String(key || '').trim() });
export const hasKey = () => !!getKey();

export async function ask({ system, context, messages }) {
  const key = getKey();
  if (!key) throw new Error('No Anthropic API key is set.');
  const turns = messages.map((m, i) => (i === 0 && m.role === 'user' ? { role: 'user', content: `Data (JSON):\n${context}\n\n${m.content}` } : m));
  const res = await fetch(`${BASE}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: MODEL, max_tokens: 4000, system, messages: turns }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `Anthropic returned ${res.status}.`);
  return (body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}
