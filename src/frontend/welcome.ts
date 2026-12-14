// ============================================================
// Welcome banner and onboarding text (pure — no DOM, no Electron).
//
// Terminal tabs get ANSI lines written into xterm; chat tabs get the
// same lines as HTML in a <pre>, so both look identical.
// ============================================================

import { S } from './ansi';
import { escapeHtml } from './markdown';

/** Ollama reachability for onboarding; null = unknown (check timed out). */
export interface OllamaStatus {
  running: boolean;
  hasModels: boolean;
}

const ART = [
  ' ░███████  ░████████   ░███████  ░████████           ░███████   ░███████',
  '░██    ░██ ░██    ░██ ░██    ░██ ░██    ░██ ░██████ ░██    ░██ ░██',
  '░██    ░██ ░██    ░██ ░█████████ ░██    ░██         ░██    ░██  ░███████',
  '░██    ░██ ░███   ░██ ░██        ░██    ░██         ░██    ░██        ░██',
  ' ░███████  ░██░█████   ░███████  ░██    ░██          ░███████   ░███████',
  '           ░██',
  '           ░██',
];

const TAGLINE = 'Terminal emulator with private, local AI powered by Ollama';

export function terminalWelcomeLines(version: string, trigger: string): string[] {
  return [
    '',
    ...ART.map((l) => `${S.brand}${l}${S.reset}`),
    '',
    ` ${S.gray}v${version} — ${TAGLINE}${S.reset}`,
    ` ${S.gray}${trigger} — open-os assistant${S.reset}`,
    '',
  ];
}

/** Onboarding shown under the banner when Ollama is down or no model is configured. */
export function terminalOnboardingLines(model: string | null, status: OllamaStatus | null, trigger: string): string[] {
  if (!status || (model && status.running)) return [];
  const b = S.brand;
  const d = S.gray;
  const w = S.white;
  const r = S.reset;

  if (model) {
    return [
      `${b}  Ollama not reachable${r}`,
      '',
      `  ${d}The Ollama server does not appear to be running.${r}`,
      `  ${d}Start it with:${r}`,
      '',
      `    ${w}ollama serve${r}`,
      '',
    ];
  }

  const lines = [`${b}  Getting started${r}`, ''];
  if (!status.running) {
    lines.push(
      `  ${d}This terminal uses ${w}Ollama${r}${d} for local AI assistance.${r}`,
      `  ${d}Install it from ${b}https://ollama.com${r}${d} and pull a model:${r}`,
      '',
      `    ${w}ollama pull llama3${r}`,
      '',
      `  ${d}Make sure the Ollama server is running (${w}ollama serve${r}${d}).${r}`,
      '',
    );
  } else if (!status.hasModels) {
    lines.push(
      `  ${d}Ollama is running but no models are installed. Pull one:${r}`,
      '',
      `    ${w}ollama pull llama3${r}`,
      '',
    );
  } else {
    lines.push(`  ${d}Ollama is ready. Select a model in the panel below to begin.${r}`, '');
  }
  lines.push(
    `  ${d}${w}${trigger}${r}${d}  invoke the AI inline assistant${r}`,
    `  ${d}${w}Click${r}${d} the bar below to open the AI panel and select a model${r}`,
    '',
  );
  return lines;
}

/** Inner HTML of the chat welcome <pre> (same line structure as the terminal banner). */
export function chatWelcomeHtml(version: string, model: string | null, status: OllamaStatus | null, trigger: string): string {
  const b = (t: string): string => `<span class="cw-brand">${t}</span>`;
  const d = (t: string): string => `<span class="cw-dim">${t}</span>`;
  const w = (t: string): string => `<span class="cw-white">${t}</span>`;

  const lines = [
    '',
    ...ART.map((l) => b(l)),
    '',
    ` ${d(`v${escapeHtml(version)} — ${TAGLINE}`)}`,
    '',
    ` ${w('Chat tab')} ${d('— This is not a terminal. Chat freely with your LLM.')}`,
    ` ${d('Each Chat tab is an independent conversation.')}`,
    ` ${d('Use Clear (right-click) or a new Chat tab to start a fresh conversation.')}`,
    '',
  ];
  if (status && model && !status.running) {
    lines.push(
      ` ${b('Ollama not reachable')}`,
      '',
      `  ${d('The Ollama server does not appear to be running.')}`,
      `  ${d('Start it with:')}  ${w('ollama serve')}`,
      '',
    );
  } else if (status && !model) {
    if (!status.running) {
      lines.push(
        ` ${b('Getting started')}`,
        '',
        `  ${d(`This app uses ${w('Ollama')} for local AI. Install from ${b('https://ollama.com')} and pull a model:`)}`,
        `    ${w('ollama pull llama3')}`,
        '',
      );
    } else {
      lines.push(`  ${d(`Press ${w(escapeHtml(trigger))} or ${w('click')} the bar below to select a model.`)}`, '');
    }
  }
  return lines.join('\n');
}
