// ============================================================
// CHAT AGENT TOOLS — registry
//
// The single place that lists the tools offered to the model.
// Each tool = OpenAI-style schema (sent to Ollama's /api/chat as
// `tools`) + a run() implementation. executeTool() never throws:
// failures come back as "ERROR: ..." text for the model to handle.
// Adding a tool = one entry in TOOLS.
// ============================================================

import type { ResolvedConfig } from '../shared/types';
import { fetchUrl } from './fetch-url';
import { webSearch } from './web-search';

export interface ToolContext {
  /** Aborted when the user cancels the query or closes the tab. */
  signal: AbortSignal;
  config: ResolvedConfig;
  /** ollama.com API key (for the 'ollama' search provider), null when not configured. */
  apiKey: string | null;
}

export interface ToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, { type: string; description?: string }>;
      required: string[];
    };
  };
}

interface Tool {
  schema: ToolSchema;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

const MAX_QUERY_CHARS = 500;
const MAX_URL_CHARS = 4096;

/** Required non-empty string argument, or throws a message the model can act on. */
function stringArg(args: Record<string, unknown>, key: string, max: number): string {
  const v = args[key];
  if (typeof v !== 'string' || !v.trim()) throw new Error(`missing "${key}" argument`);
  if (v.length > max) throw new Error(`"${key}" is too long (max ${max} characters)`);
  return v.trim();
}

const TOOLS: Record<string, Tool> = {
  web_search: {
    schema: {
      type: 'function',
      function: {
        name: 'web_search',
        description:
          'Search the web. Use for current events, recent facts, or information outside your training data. ' +
          'Returns the top results with title, URL and snippet.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'The search query' } },
          required: ['query'],
        },
      },
    },
    run: (args, ctx) => webSearch(stringArg(args, 'query', MAX_QUERY_CHARS), ctx),
  },
  fetch_url: {
    schema: {
      type: 'function',
      function: {
        name: 'fetch_url',
        description:
          'Fetch a public web page (http/https) and return its readable text (up to 6000 characters). ' +
          'Use after web_search, or when the user gives a URL.',
        parameters: {
          type: 'object',
          properties: { url: { type: 'string', description: 'The http(s) URL to fetch' } },
          required: ['url'],
        },
      },
    },
    run: (args, ctx) => fetchUrl(stringArg(args, 'url', MAX_URL_CHARS), ctx),
  },
};

export function getToolSchemas(): ToolSchema[] {
  return Object.values(TOOLS).map((t) => t.schema);
}

export function getToolNames(): string[] {
  return Object.keys(TOOLS);
}

/** Run a tool by name. Never throws; errors are returned as "ERROR: <message>". */
export async function executeTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const tool = Object.prototype.hasOwnProperty.call(TOOLS, name) ? TOOLS[name] : undefined;
  if (!tool) return `ERROR: unknown tool "${name}". Available tools: ${getToolNames().join(', ')}`;
  try {
    return await tool.run(args, ctx);
  } catch (err) {
    return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
  }
}
