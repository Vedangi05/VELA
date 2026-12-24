import { parsePrefCommand, type PrefCommand } from './prefCommands';

// Understands what the shopper said. Runs offline with simple rules, so it is
// instant and costs nothing. Later phases can hand unclear requests to Gemini.

export type Intent =
  | { type: 'find_usual'; query: string }
  | { type: 'list_usuals' }
  | { type: 'save_usual'; category: string }
  | { type: 'learn_look'; query: string } // "learn how my coffee looks"
  | { type: 'forget_usual'; query: string }
  | { type: 'pref'; cmd: PrefCommand }
  | { type: 'yes' }
  | { type: 'no' }
  | { type: 'show_options'; query: string }
  | { type: 'help_get' }
  | { type: 'pick_option'; index: number } // 0-based
  | { type: 'option_details'; index: number }
  | { type: 'options_cheapest' }
  | { type: 'read_options' }
  | { type: 'ask_options'; question: string } // a question about options already compared
  | { type: 'describe'; question?: string }
  | { type: 'repeat' }
  | { type: 'stop' }
  | { type: 'stop_listening' }
  | { type: 'my_prefs' }
  | { type: 'open_settings' }
  | { type: 'help' }
  | { type: 'unknown'; text: string };

export function parseIntent(raw: string): Intent {
  const text = raw.toLowerCase().replace(/[.,!?]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return { type: 'unknown', text: raw };

  if (/\b(stop|pause) listening\b|\bhands[- ]?free off\b|\bthat'?s all\b|\bgoodbye\b/.test(text)) return { type: 'stop_listening' };
  if (/^(stop|quiet|be quiet|shush|cancel)$/.test(text)) return { type: 'stop' };
  if (/\b(what are|tell me|read)\b.*\bmy (preferences|diet|settings)\b/.test(text)) return { type: 'my_prefs' };
  if (/\b(open|go to|show)\b.*\bsettings\b/.test(text)) return { type: 'open_settings' };
  if (/\b(repeat|say (that|it) again|what did you say|come again)\b/.test(text)) return { type: 'repeat' };
  if (/^(yes|yeah|yep|yes please|sure|ok|okay|correct|do it|confirm)$/.test(text)) return { type: 'yes' };
  if (/^(no|nope|no thanks|don'?t|cancel that|never mind|nevermind)$/.test(text)) return { type: 'no' };
  const pref = parsePrefCommand(raw);
  if (pref) return { type: 'pref', cmd: pref };
  if (/\b(help|what can you do|commands)\b/.test(text) && !/\bhelp me (get|find)\b/.test(text)) {
    return { type: 'help' };
  }

  const learn = text.match(/\b(?:learn|teach you|memorize|remember)\b\s+(?:how\s+)?(?:my\s+)?(?:usual\s+)?(.+?)\s+(?:looks?|look like)$/)
    ?? text.match(/\b(?:learn|teach you)\s+(?:what\s+)?my\s+(?:usual\s+)?(.+?)(?:\s+looks?(?: like)?)?$/);
  if (learn && learn[1] && !/\b(this|it)\b/.test(learn[1])) return { type: 'learn_look', query: learn[1].trim() };

  if (/\b(save|remember|add|set)\b.*\b(usual|regular)\b/.test(text)) {
    const cat = text.match(/\b(?:usual|regular)\s+(.+)$/);
    return { type: 'save_usual', category: (cat?.[1] ?? '').replace(/\b(please|item|product)\b/g, '').trim() };
  }
  const forget = text.match(/\b(?:forget|delete|remove)\b.*\bmy (?:usual|regular)\s*(.*)$/);
  if (forget) return { type: 'forget_usual', query: forget[1].trim() };

  if (/\b(what are|list|tell me|read)\b.*\b(usuals|usual items|my usual)\b/.test(text) || /^my usuals$/.test(text)) {
    return { type: 'list_usuals' };
  }

  const usual = text.match(/\b(?:find|get|where(?: is|'s)?|look for|locate)?\s*(?:me\s+)?my (?:usual|regular|normal)\s*(.*)$/);
  if (usual) return { type: 'find_usual', query: usual[1]?.trim() ?? '' };

  if (/\b(read|say|repeat|tell me)\b.*\b(the )?options\b/.test(text) && !/\bunder\b/.test(text)) {
    return { type: 'read_options' };
  }
  if (/\b(which|what)\b.*\b(cheapest|least expensive|lowest price)\b/.test(text) && /\b(one|was|option|options)\b/.test(text)) {
    return { type: 'options_cheapest' };
  }

  const option = text.match(
    /\b(?:option|number)\s*(one|two|three|four|five|1|2|3|4|5)\b|\b(first|second|third|fourth|fifth)\s*(?:one|option)\b/,
  );
  if (option) {
    const index = optionIndex(option[1] ?? option[2]);
    if (/\b(tell me (more )?about|more about|details|describe|what about|what is|what's)\b/.test(text)) {
      return { type: 'option_details', index };
    }
    if (/^(is|are|does|do|has|have|how|which|why|can|will)\b/.test(text)) return { type: 'ask_options', question: raw };
    return { type: 'pick_option', index };
  }

  if (/\bhelp me get\b|\bthat one\b|\bguide me\b|\btake me to\b/.test(text)) return { type: 'help_get' };

  if (
    /\b(options|show me|which|compare|cheapest|healthiest|least|lowest|under \$?\d|below \$?\d|less than \$?\d)\b/.test(text) ||
    /\bwhat .* (under|below|less than)\b/.test(text) ||
    /\b(is there|are there|do you see|anything|any)\b.*\b(vegan|vegetarian|gluten|organic|sugar|dairy|keto|healthy|cheap|deal|sale|discount)/.test(text)
  ) {
    return { type: 'show_options', query: raw };
  }

  if (/\b(what('s| is) (this|that|in front)|what do you see|describe|read (this|that|the label)|look at|what does (this|that|it) look like|what am i (holding|looking at))\b/.test(text)) {
    return { type: 'describe', question: raw };
  }

  return { type: 'unknown', text: raw };
}

function optionIndex(w: string): number {
  const words = [['one', '1', 'first'], ['two', '2', 'second'], ['three', '3', 'third'], ['four', '4', 'fourth'], ['five', '5', 'fifth']];
  const i = words.findIndex((group) => group.includes(w));
  return i < 0 ? 0 : i;
}

/** "show me my options" with no details → empty query (Vela just lists what's there). */
export function optionsQuery(raw: string): string {
  const t = raw.toLowerCase().replace(/[.,!?]/g, '').trim();
  return /^(show me |what are |tell me )?(my |the )?(options|choices)( here)?$/.test(t) ? '' : raw.trim();
}

export const HELP_TEXT =
  'You can say: find my usual coffee, and I will guide you along the shelf. ' +
  'What vegetarian pizzas here are under 6 dollars. Help me get that one, or get option 2. ' +
  'What are my usuals. Remember this as my usual coffee. Learn how my coffee looks. ' +
  'I am vegetarian. Speak faster. ' +
  'What is in front of me. Repeat. Or stop.';
