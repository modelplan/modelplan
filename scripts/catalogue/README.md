# Text catalogue

Add a canonical locale tag to `locales.json` and a flat JSON object in
`<tag>.json`. Each file must have the same keys and parameter names and
types as English. Keys and parameter names use lower camel case. Run
`node scripts/catalogue/generate.mjs` and commit the generated files.

The supported ICU subset uses `{name}` for text, `{amount, number}` for
a number, `{day, date}` for Unix milliseconds and `{elapsed, duration}`
for whole seconds. One cardinal plural per message takes an integer.
For example, `{count, plural, one {# item} other {# items}}` requires
`other` and accepts the CLDR categories. The branches can contain
other parameters. Braces are reserved for this syntax.

Go constructors return a key and a parameter map. Arguments follow
alphabetical parameter order. TypeScript accessors take the requested
locale and named arguments. They use the exact tag, then its language,
then English, and format with Intl. Apple resources use a native plural
substitution and positional string arguments in the same order as Go.
The native caller supplies locale-formatted strings for non-plural values.

The i18n test checks generated output and per-file literal counts.
The inventory counts text-bearing strings conservatively, including
technical strings that might reach a view. It scans rows and surfaces,
native Swift product sources and the cockpit source and shared runtime
outside the Rocket skin. When removing literals, lower the corresponding
counts in `literals.json` and remove zero entries. A reduction cannot
offset growth in another file. A count cannot detect a one-for-one
replacement within a file.
