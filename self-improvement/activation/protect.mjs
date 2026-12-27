import { classifyAgentPath } from '../agents/index.mjs';

// Deliberately narrow pilot: no infrastructure, workflow, dependency or guard changes.
// Project-specific harnesses outside these known paths still need independent review.
export function protectTarget(target, config) {
  if (typeof target !== 'string' || !/^[a-zA-Z0-9._/-]+$/.test(target) ||
      target.split('/').some(part => !part || part === '.' || part === '..') ||
      /(^|\/)(?:node_modules|\.git|\.ai-context|self-improvement)(?:\/|$)/.test(target) ||
      /^(?:\.github\/|scripts\/(?:validation|local-codex)\/|evaluation-controls\/|bin\/ai-context\.mjs$|ai-context(?:\.|-))/.test(target) ||
      classifyAgentPath(target, config.agents)?.protected ||
      /(^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|(?:vitest|jest|playwright|eslint|next|vite|tsconfig|prettier)[^/]*\.(?:js|mjs|cjs|ts|json)|\.prettierignore|\.gitignore|\.vercelignore|\.gitattributes)$/.test(target) ||
      target === config.evaluation?.controlsPath) {
    throw Error('Protected learning or quality infrastructure target; use separate manual review');
  }
}
