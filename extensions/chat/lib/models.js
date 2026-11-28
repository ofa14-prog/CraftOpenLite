// Display names and logos for agents and models.

export const AGENTS = {
  claude: { name: 'Claude Code', logo: 'claudecode' },
  codex: { name: 'Codex', logo: 'codex' },
  antigravity: { name: 'Antigravity', logo: 'antigravity' },
  opencode: { name: 'OpenCode', logo: 'opencode' },
};

const WORDS = { gpt: 'GPT', ai: 'AI', oss: 'OSS', mini: 'mini', nano: 'nano', o1: 'o1', o3: 'o3', o4: 'o4', xai: 'xAI', glm: 'GLM', qwen: 'Qwen', kimi: 'Kimi', deepseek: 'DeepSeek' };
const ALIASES = {
  default: 'Default',
  opus: 'Claude Opus (latest)',
  sonnet: 'Claude Sonnet (latest)',
  haiku: 'Claude Haiku (latest)',
  fable: 'Claude Fable (latest)',
  opusplan: 'Opus plan mode',
};

const cap = (w) => WORDS[w.toLowerCase()] || (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1));

/** "claude-opus-5-5" -> "Claude Opus 5.5", "gpt-6-sol" -> "GPT-6 Sol", "anthropic/claude-sonnet-4" -> "Claude Sonnet 4". */
export function modelName(id) {
  if (!id) return 'Default';
  if (ALIASES[id]) return ALIASES[id];
  let s = String(id).split('/').pop().replace(/\[.*\]$/, '');
  s = s.replace(/-\d{8}$/, '').replace(/@.*$/, '');
  let m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/i.exec(s);
  if (m) return `Claude ${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
  m = /^claude-(\d+)(?:-(\d+))?-([a-z]+)$/i.exec(s);
  if (m) return `Claude ${cap(m[3])} ${m[1]}${m[2] ? `.${m[2]}` : ''}`;
  m = /^gpt-([\d.]+)(?:-(.+))?$/i.exec(s);
  if (m) return `GPT-${m[1]}${m[2] ? ` ${m[2].split('-').map(cap).join(' ')}` : ''}`;
  m = /^gemini-([\d.]+)-(.+)$/i.exec(s);
  if (m) return `Gemini ${m[1]} ${m[2].split('-').map(cap).join(' ')}`;
  return s.split(/[-_]/).map(cap).join(' ').replace(/(\d) (\d)/g, '$1.$2');
}

/** Which provider logo a model gets. */
export function modelLogo(id, agent) {
  const s = String(id || '').toLowerCase();
  if (/claude|opus|sonnet|haiku|fable|anthropic/.test(s)) return 'claude';
  if (/gpt|openai|codex|^o\d/.test(s)) return 'openai';
  if (/gemini|google/.test(s)) return 'gemini';
  return AGENTS[agent] ? AGENTS[agent].logo : 'claudecode';
}

export function logo(name, size = 16) {
  const img = document.createElement('img');
  img.src = `../assets/logos/${name}.svg`;
  img.width = size;
  img.height = size;
  img.alt = '';
  img.className = 'logo';
  return img;
}
