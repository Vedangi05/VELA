// Changing preferences by voice: "I'm vegetarian", "I'm allergic to nuts", "speak faster",
// "turn on hands-free", "avoid palm oil", "clear my preferences".

export type PrefCommand =
  | { type: 'diet'; diet: string; on: boolean }
  | { type: 'avoid'; text: string }
  | { type: 'clear' }
  | { type: 'speed'; rate: number }
  | { type: 'handsFree'; on: boolean }
  | { type: 'budget'; budget: 'value' | 'balanced' | 'any' };

const DIET_PATTERNS: [RegExp, string][] = [
  [/\bvegans?\b/, 'vegan'],
  [/\bvegetarians?\b|\bdon'?t eat meat\b|\bno meat\b/, 'vegetarian'],
  [/\b(nut|nuts|peanut|peanuts|tree nut|tree nuts)\b/, 'nut-free'],
  [/\b(gluten|celiac|coeliac)\b/, 'gluten-free'],
  [/\b(dairy|lactose|milk allergy)\b/, 'dairy-free'],
  [/\b(egg|eggs)\b/, 'egg-free'],
  [/\bhalal\b/, 'halal'],
  [/\bkosher\b/, 'kosher'],
  [/\b(low sugar|diabetic|sugar free|no sugar)\b/, 'low-sugar'],
  [/\b(low sodium|low salt|no salt)\b/, 'low-sodium'],
];

export function parsePrefCommand(raw: string): PrefCommand | null {
  const t = raw.toLowerCase().replace(/[.,!?’]/g, (m) => (m === '’' ? "'" : ' ')).replace(/\s+/g, ' ').trim();

  if (/\b(clear|reset|remove all|delete)\b.*\b(preferences|diet|settings)\b/.test(t)) return { type: 'clear' };

  // Speech speed
  if (/\b(speak|talk|read|go)\b.*\bfaster\b|\bspeed up\b/.test(t)) return { type: 'speed', rate: 1.25 };
  if (/\b(speak|talk|read|go)\b.*\bslower\b|\bslow down\b/.test(t)) return { type: 'speed', rate: 0.8 };
  if (/\bnormal speed\b/.test(t)) return { type: 'speed', rate: 1.0 };

  // Hands-free
  if (/\bhands[- ]?free\b/.test(t)) {
    if (/\b(off|stop|disable|turn off|no)\b/.test(t)) return { type: 'handsFree', on: false };
    if (/\b(on|start|enable|turn on|use)\b/.test(t)) return { type: 'handsFree', on: true };
  }

  // Budget
  if (/\b(prefer|always|i want|i like|show me)\b.*\b(best value|cheapest first|cheapest|cheap|save money)\b/.test(t) && !/\b(which|what)\b/.test(t)) {
    return { type: 'budget', budget: 'value' };
  }
  if (/\b(don'?t|do not) (mind|care about) (the )?(price|cost)\b/.test(t)) return { type: 'budget', budget: 'any' };

  // Avoid list: "avoid palm oil", "don't show me Nestlé"
  const avoid = t.match(/^(?:please )?(?:avoid|don'?t show me|never show me|i (?:don'?t|do not) want)\s+(.+)$/);
  if (avoid && !DIET_PATTERNS.some(([re]) => re.test(avoid[1]))) return { type: 'avoid', text: avoid[1].trim() };

  // Diet statements need a personal cue so questions like "is this vegan?" aren't mistaken for settings.
  const personal = /\b(i'?m|i am|i'?ve|i have|i eat|i don'?t eat|i do not eat|i can'?t (eat|have)|i cannot (eat|have)|i'?m not|i am not|no longer|allergic|allergy|intolerant|intolerance|my diet|add|remove|set|i follow|i keep)\b/;
  if (personal.test(t) && !/^(is|are|does|do|which|what|has|have)\b/.test(t)) {
    for (const [re, diet] of DIET_PATTERNS) {
      if (re.test(t)) {
        const off = /\b(not|no longer|remove|stop being|anymore|don'?t need)\b/.test(t) && !/\b(i don'?t eat|i do not eat|can'?t (eat|have)|cannot (eat|have))\b/.test(t);
        return { type: 'diet', diet, on: !off };
      }
    }
  }
  return null;
}
