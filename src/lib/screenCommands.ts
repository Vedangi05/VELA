// Short voice commands used while searching, guiding and comparing.
// Pure function, so it's easy to test and extend.

export type ScreenCommand =
  | { type: 'done' } // stop / go back
  | { type: 'alternatives' }
  | { type: 'get' } // help me get it
  | { type: 'check' } // check the package I'm holding
  | { type: 'again' } // search / scan again
  | { type: 'option'; index: number } // 0-based
  | { type: 'details'; index: number }
  | { type: 'where' }
  | { type: 'repeat' }
  | { type: 'describe' }
  | { type: 'help' }
  | { type: 'unknown'; text: string };

const NUMBERS: Record<string, number> = {
  one: 0, '1': 0, first: 0, two: 1, '2': 1, second: 1, three: 2, '3': 2, third: 2,
  four: 3, '4': 3, fourth: 3, five: 4, '5': 4, fifth: 4,
};

export function parseScreenCommand(raw: string): ScreenCommand {
  const t = raw.toLowerCase().replace(/[.,!?’']/g, '').replace(/\s+/g, ' ').trim();
  if (!t) return { type: 'unknown', text: raw };

  if (/\b(help|what can i say|commands)\b/.test(t) && !/\bhelp me\b/.test(t)) return { type: 'help' };
  if (/\b(repeat|say (that|it) again|what did you say|come again|pardon)\b/.test(t)) return { type: 'repeat' };

  const opt = t.match(/\b(?:option|number)\s*(one|two|three|four|five|[1-5])\b|\b(first|second|third|fourth|fifth)\s*(?:one|option)?\b/);
  if (opt) {
    const index = NUMBERS[opt[1] ?? opt[2]] ?? 0;
    if (/\b(tell me|more about|details|describe|what about|what is|whats)\b/.test(t)) return { type: 'details', index };
    return { type: 'option', index };
  }

  if (/\b(alternative|alternatives|something else|other options|substitute|replacement|instead)\b/.test(t)) return { type: 'alternatives' };
  if (/\b(check|verify|is this (it|right|correct|the one|the right one)|am i holding|im holding|i am holding|did i get it|right one)\b/.test(t)) {
    return { type: 'check' };
  }
  if (/\b(help me get|get it|get that|take me( to it)?|guide me|lead me|show me where)\b/.test(t)) return { type: 'get' };
  if (/\b(again|keep (searching|looking|going)|try again|retry|scan|search more|look more)\b/.test(t)) return { type: 'again' };
  if (/\b(where is it|where was it|which way|wheres it|where)\b/.test(t)) return { type: 'where' };
  if (/\b(what is (this|that|in front)|whats (this|that|in front)|what do you see|describe|read (this|that|the label))\b/.test(t)) {
    return { type: 'describe' };
  }
  if (/\b(stop|cancel|done|finish|finished|back|go back|exit|close|quit|thats all|im done|i am done|got it|thank you|thanks|home)\b/.test(t)) {
    return { type: 'done' };
  }
  return { type: 'unknown', text: raw };
}
