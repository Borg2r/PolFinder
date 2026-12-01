// Rydding av det brukeren har skrevet, før det lagres. Ren logikk uten import, så den
// kan testes i Node.

/**
 * Felles linjeskift og ingen luft i endene. `singleLine` slår sammen alt mellomrom –
 * for felt som vises på én linje (en milepæls tittel).
 */
export function cleanText(value, singleLine = false) {
  let text = String(value ?? '').replace(/\r\n?/g, '\n');
  if (singleLine) text = text.replace(/\s+/g, ' ');
  return text.trim();
}

/**
 * Kortet setter selv «…» rundt et sitat. Har brukeren skrevet anførselstegn rundt
 * hele sitatet, tas de bort – ellers blir det dobbelt opp. Står det anførselstegn
 * inni også (en replikk i replikken), er det tryggest å la alt stå.
 */
export function stripOuterQuotes(text) {
  const m = /^[«"“„'’]\s*([\s\S]*?)\s*[»"”“'’]$/.exec(text);
  if (!m || /[«»"“”„]/.test(m[1])) return text;
  return m[1];
}
