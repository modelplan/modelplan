// SPDX-License-Identifier: MIT
// The one definition of a generated file: linguist-generated in the root .gitattributes, which GitHub also reads to fold it in
// a diff. The merge gate and check-pr-body.mjs read main's copy, never the pull request's. Of the pattern syntax only
// "*", "?" and "**" are read; merge-gates.test.mjs holds the answers to git check-attr's.

function pattern(text) {
  const p = text.replace(/^\//, "");
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const segment = i === 0 || p[i - 1] === "/";
    if (segment && p.startsWith("**/", i)) { re += "(?:.*/)?"; i += 2; }
    else if (segment && p.slice(i) === "**") { re += ".*"; i += 1; }
    else if (p[i] === "*") re += "[^/]*";
    else if (p[i] === "?") re += "[^/]";
    else re += p[i].replace(/[.+^${}()|[\]\\]/, "\\$&");
  }
  // Without a slash a pattern names a file of any folder.
  return new RegExp(`${text.includes("/") ? "^" : "(?:^|/)"}${re}$`);
}

// text: the content of .gitattributes. Returns (path) => whether the file is generated; the last line that says wins.
export function generatedFiles(text) {
  const rules = [];
  for (const line of String(text ?? "").split("\n")) {
    const [name, ...attributes] = line.trim().split(/\s+/);
    if (!name || name.startsWith("#")) continue;
    for (const a of attributes) {
      const said = /^([-!]?)linguist-generated(?:=(.*))?$/.exec(a);
      if (said) rules.push({ re: pattern(name), generated: !said[1] && (said[2] === undefined || said[2] === "true") });
    }
  }
  return (path) => rules.findLast((r) => r.re.test(path))?.generated ?? false;
}
