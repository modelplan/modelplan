# Text catalogue

Add a canonical locale tag to `locales.json` and a flat JSON object in
`<tag>.json`. Each file must have the same keys and parameter names and
types as English. Keys and parameter names use lower camel case; a key may
name its area with a dot, as the keys on the wire do (`summary.readersOff`
is the function `summaryReadersOff`). Run
`node scripts/catalogue/generate.mjs` and commit the generated files.

The supported ICU subset uses `{name}` for text, `{amount, number}` for
a number, `{day, date}` for Unix milliseconds and `{elapsed, duration}`
for whole seconds. One cardinal plural per message takes an integer.
For example, `{count, plural, one {# item} other {# items}}` requires
`other` and accepts the CLDR categories. The branches can contain
other parameters. A parameter used only inside the plural must occur in
every branch. Spaces inside a branch belong to its text. Braces are
reserved for this syntax.

Each generated file stands with its reader:

- `cli/internal/catalogue/catalogue.go` for the engine;
- `desktop/cockpit/generated/catalogue.ts` for the Deck, formatted by
  `desktop/cockpit/src/catalogue-format.ts`;
- `clients/swift/ModelPlanWire/Sources/ModelPlanWire/Catalogue.swift` for the
  native surfaces. `swift build`, which builds the app, copies a string
  catalogue without compiling it, so the app cannot read the `.xcstrings` yet;
- `generated/Localizable.xcstrings`, the same messages as an Apple resource.

Go and Swift format messages whose parameters are all text. The engine needs
that only for the text pair it delivers to older clients. Before the first
message with a plural, number, date or duration reaches a native surface, the
app build has to compile the string catalogue.

The engine sends the key; the surface formats it in the requested locale, then
its base language, then English. For a key it does not know, or without the
key, a surface shows the text the engine delivered. It never shows the key.

Go constructors return a key and a parameter map. Arguments follow
alphabetical parameter order. TypeScript accessors take the requested
locale and named arguments. They use the exact tag, then its language,
then English, and format with Intl. The Apple resources use a native plural
substitution and positional string arguments in the same order as Go.
The native caller supplies locale-formatted strings for non-plural values.

The i18n test checks generated output, matching keys and parameter types, and
that no surface keeps its own copy of a sentence that is here.

It also compares visible literal counts with the Git base independently
for Go rows and surfaces, native and client Swift, and Deck source and
shared runtime. Moves within an area are allowed. A reduction in one area
cannot offset growth in another. The scanner uses source context to distinguish
labels from protocol values. It cannot detect one-for-one replacements or
resolve every string passed through a variable.

## Glossary

Every sentence here uses these words:

- quota / 额度: what a subscription allows. Never limit, allowance or plan
  tokens.
- left / used: always with the percent. used up: the state now. run out /
  ran out: the event. last: the opposite.
- resets: the only English verb for the return of quota. In Chinese only a
  used-up quota says 恢复, otherwise 重置.
- pay as you go: never PAYG, overage or metered. of total: a part of the
  tokens, never beside the word quota.
- token 占比 / Token share: a share of tokens, never a share of quota.
- 模型 in every Chinese text. session, model and effort stay as they are;
  "Session" is never the name of the 5-hour quota.
- unknown account: no account could be confirmed. "est." for money, "~" for
  times and percents, "may" or "likely" for forecasts.
- On screen d, h and m ("Resets in 4d"); in hover and spoken text full words,
  and "~" is spoken "about". From 36 hours on in days, below that in hours.
