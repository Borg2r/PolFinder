// Dato for et minne. Nesten alltid «i dag» eller «i går», så de to er ett trykk unna.
// Alt annet velges i nettleserens egen datovelger, som alle kjenner fra før.

import { addDays, formatDate, isIsoDate, todayIso } from '/shared/dates.js';
import { cx } from '../lib/cx.js';
import { html } from '../lib/ui.js';
import { Chip } from './choice.js';
import { useField } from './form.js';

/**
 * @param {{ value: string, onChange: (iso: string) => void, max?: string, min?: string }} props
 *   `value` og `max` er «ÅÅÅÅ-MM-DD». Standard `max` er i dag: minner skjer ikke i framtiden.
 */
export function DateField({ value, onChange, max, min = '1900-01-01', id, class: className }) {
  const field = useField();
  const today = todayIso();
  const yesterday = addDays(today, -1);
  const limit = max ?? today;

  const onInput = (event) => {
    const next = event.currentTarget.value;
    // Tomt felt (brukeren visket ut) eller halvskrevet dato: vent til den er hel.
    if (isIsoDate(next) && next <= limit && next >= min) onChange?.(next);
  };

  return html`
    <div class=${cx('date-field', className)} role="group" aria-labelledby=${field?.labelId}>
      <${Chip} selected=${value === today} onClick=${() => onChange?.(today)}>I dag<//>
      <${Chip} selected=${value === yesterday} onClick=${() => onChange?.(yesterday)}>I går<//>
      <input
        type="date"
        class="input date-input"
        id=${id ?? field?.id}
        value=${value ?? ''}
        min=${min}
        max=${limit}
        aria-label=${value ? `Dato: ${formatDate(value, 'weekday')}` : 'Velg dato'}
        aria-describedby=${field?.describedBy}
        aria-invalid=${field?.invalid ? 'true' : undefined}
        onInput=${onInput}
      />
    </div>
  `;
}
