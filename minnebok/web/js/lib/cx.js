// Setter sammen klassenavn: cx('chip', selected && 'is-selected', { 'is-busy': busy }).
// Alt som er falskt hoppes over, så maler slipper å lime tekst for hånd.

export function cx(...parts) {
  const out = [];
  for (const part of parts) {
    if (!part) continue;
    if (typeof part === 'string') out.push(part);
    else if (Array.isArray(part)) {
      const inner = cx(...part);
      if (inner) out.push(inner);
    } else if (typeof part === 'object') {
      for (const [name, on] of Object.entries(part)) if (on) out.push(name);
    }
  }
  return out.join(' ');
}
