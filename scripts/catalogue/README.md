# Text catalogue

Put each key in a file named **<key>.json** under
\`cli/internal/catalogue/i18n/messages/\`. Its fields are the locales in
\`locales.json\`. For example, \`summary.readersOff.json\` contains

\`\`\`json
{
  "en": "Reading is off",
  "zh-CN": "读取已关闭"
}
\`\`\`

Run \`node scripts/catalogue/generate.mjs\` and commit the source, its
byte-identical Swift copy and the per-key native callers. Keys and parameter
names use lower camel case. A dot names an area on the wire and capitalizes
the following letter in the function name.

The supported ICU subset uses `{name}` for text, `{amount, number}` for
a number, `{day, date}` for Unix milliseconds and `{elapsed, duration}`
for whole seconds. One cardinal plural per message takes an integer.
For example, `{count, plural, one {# item} other {# items}}` requires
`other` and accepts the CLDR categories. The branches can contain
other parameters. A parameter used only inside the plural must occur in
every branch. Spaces inside a branch belong to its text. Braces are
reserved for this syntax.

Go embeds the files and caches each requested key. SwiftPM copies the
\`messages\` directory into the Wire bundle. The packager installs it in
\`Contents/Resources\` before signing. Swift caches the catalogue at first use.
Go and Swift format text parameters only. The cockpit generates its ignored
\`generated/catalogue.ts\` before compilation and formats all types with Intl.

For an open PR, merge the new main into the branch. Before resolving the
catalogue conflicts, run \`node scripts/catalogue/split.mjs\` at the repository
root. It reads the old locale tables and keeps the existing per-key files.
During a merge it stages the new files, keeps the migration readers and
removes the obsolete tables and generated files. Run
\`node --test scripts/tests/i18n-pairs.test.mjs\`. The converter is temporary
and can be removed two weeks after the migration.

The engine sends the key; the surface formats it in the requested locale, then
its base language, then English. For a key it does not know, or without the
key, a surface shows the text the engine delivered. It never shows the key.

Go constructors return a key and a parameter map. Arguments follow
alphabetical parameter order. TypeScript accessors take the requested
locale and named arguments. They use the exact tag, then its language,
then English, and format with Intl.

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
