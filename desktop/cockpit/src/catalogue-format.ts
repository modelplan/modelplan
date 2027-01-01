// SPDX-License-Identifier: MIT
type Part = string | {
  name: string;
  type: string;
  forms?: Record<string, Part[]>;
};
type Patterns = Record<string, Record<string, Part[]>>;

export function format(patterns: Patterns, requested: string, key: string,
                       params: Record<string, string | number>): string {
  let tag = '';
  try {
    tag = Intl.getCanonicalLocales(requested)[0] ?? '';
  } catch {
    // Invalid locale tags use the same fallback as unsupported languages.
  }
  const locale = [tag, tag.split('-')[0], 'en'].find(id => Object.hasOwn(patterns, id))!;
  if (!Object.hasOwn(patterns[locale], key)) throw new Error('Missing catalogue key ' + key);
  const message = patterns[locale][key];
  const number = new Intl.NumberFormat(locale);

  function render(parts: Part[], count?: number): string {
    return parts.map(part => {
      if (typeof part === 'string') {
        return count === undefined ? part : part.replaceAll('#', number.format(count));
      }
      const value = params[part.name];
      if (part.type === 'text' && typeof value === 'string') return value;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('Invalid catalogue parameter ' + part.name);
      }
      const n = value;
      switch (part.type) {
        case 'number': return number.format(n);
        case 'date': return new Intl.DateTimeFormat(locale).format(n);
        case 'duration': {
          const DurationFormat = (Intl as typeof Intl & {
            DurationFormat: new (locale: string) => {
              format(value: { hours: number; minutes: number; seconds: number }): string;
            };
          }).DurationFormat;
          return new DurationFormat(locale).format({
            hours: Math.trunc(n / 3600),
            minutes: Math.trunc(n / 60) % 60,
            seconds: n % 60,
          });
        }
        case 'plural': {
          const category = new Intl.PluralRules(locale).select(n);
          return render(part.forms![category] ?? part.forms!.other, n);
        }
        default: throw new Error('Unsupported catalogue parameter ' + part.type);
      }
    }).join('');
  }
  const result = render(message);
  if (!result.trim()) throw new Error('Empty catalogue message ' + key);
  return result;
}
