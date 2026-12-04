// Layer guard. Run: node scripts/check-layers.mjs   (also run by scripts/check-design.mjs)
//   lib/            = API / auth / permission / design-loader layer (CORE). Must not import ui/, core/, design/ or app.js,
//                     and must not build UI.
//   ui/             = UI primitives (CORE): safe DOM builder, dialogs, toasts, tables. No fetch / XHR / storage / API paths,
//                     no lib/api.js, no core/.
//   core/, app.js   = the facade the design layer sees (ctx), actions, auth and the bootstrap (CORE). No fetch / XHR /
//                     storage / API paths (all of that goes through lib/); no static imports of design/ (only
//                     lib/design.js loads it, dynamically).
//   settings modules (D31) = core/settings.js, ui/settings*.js, lib/shop-settings.js, lib/ecpay.js, lib/publish-hook.js hold or pass secrets (HashKey, HashIV, the publish-hook URL, a signing
//                     secret). They may not use console.*, storage (localStorage, sessionStorage, indexedDB, caches, cookies), the network or history / location / URLSearchParams
//                     directly, may not import anything from design/ or design-defaults/, may not use dynamic import() or eval, may not reach a global by a computed name
//                     (window["..."]), and (outside lib/) may not call JSON.stringify: the request body is built in lib/ only. The scan reads TOKENS (strings, comments and
//                     template text are not code), so a banned name is found however the line is formatted.
//   design/, design-defaults/ = presentation views and data. Scanned by scripts/check-design.mjs (no imports of the
//                     core at all: everything arrives through ctx).
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { lexAll } from "./lib/design-scan.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const js = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => f.endsWith(".js") && !f.includes(".min.")).map((f) => join(dir, f)) : []);
// One left-to-right pass: comments, strings and template literals are tokenised together.
// A "//" counts as a line comment only at the start of a line or after a space (as before). Unclosed strings end at the line break.
function strip(s) {
  let out = "", i = 0;
  const n = s.length;
  const EOL = "\n\r  ";
  const KEYWORDS = new Set(["return", "typeof", "case", "throw", "else", "do", "in", "of", "void", "delete", "new", "yield", "await"]);
  // what the last significant (non-space, non-comment) code looked like, to tell a regular-expression literal from a division
  let lastCh = "", word = "", inWord = false, wordAfterDot = false, ambiguous = false;
  let suppressUntil = -1; // where a "/" could be read two ways, comments are not recognised up to this index (the text stays visible)
  let noCommentEnd = false; // an unclosed "/*" was met: no later "*/" exists, so the search is not repeated
  const value = () => { lastCh = "v"; word = ""; inWord = false; ambiguous = false; }; // a string, template or regex literal just ended: a "/" after it is a division
  const note = (c) => {
    if (/\s/.test(c)) { inWord = false; return; }
    ambiguous = c === "}" || c === ")" || c === "]" || ((c === "+" || c === "-") && lastCh === c); // after a closing bracket or a postfix ++ / --, "/" may be either
    if (/[\w$]/.test(c)) { if (!inWord) { word = ""; wordAfterDot = lastCh === "."; inWord = true; } word += c; lastCh = c; return; }
    word = ""; inWord = false; lastCh = c;
  };
  const regexAllowed = () => lastCh === "" || ambiguous || "(,=:[!&|?{};+-*%<>~^/".includes(lastCh) || (inWord || word) && KEYWORDS.has(word) && !wordAfterDot;
  const regexEnd = (at) => { let k = at + 1, cls = false; const lim = Math.min(n, at + 1000); while (k < lim && !EOL.includes(s[k])) { const d = s[k]; if (d === "\\") { k += 2; continue; } k++; if (d === "[") cls = true; else if (d === "]") cls = false; else if (d === "/" && !cls) return k; } return -1; };
  const lineStart = (at) => { let k = at - 1; while (k >= 0 && (s[k] === " " || s[k] === "\t")) k--; return k < 0 || EOL.includes(s[k]); }; // only blanks between the line start and here
  const str = (q) => { out += q; i++; while (i < n) { const c = s[i]; if (c === "\\") { const w = s[i + 1] === "\r" && s[i + 2] === "\n" ? 3 : 2; out += s.slice(i, i + w); i += w; continue; } if (EOL.includes(c)) break; out += c; i++; if (c === q) break; } value(); };
  // one loop with an explicit stack (no recursion): mode "c" is code, mode "t" is template text; depth counts "{" inside a ${ } substitution (-1 outside one)
  const stack = [];
  let mode = "c", depth = -1;
  while (i < n) {
    const c = s[i];
    if (mode === "t") {
      if (c === "\\") { out += s.slice(i, i + 2); i += 2; continue; }
      if (c === "`") { out += c; i++; value(); const p = stack.pop(); mode = p.mode; depth = p.depth; continue; }
      if (c === "$" && s[i + 1] === "{") { out += "${"; i += 2; lastCh = "{"; word = ""; inWord = false; ambiguous = false; stack.push({ mode: "t", depth }); mode = "c"; depth = 0; continue; }
      out += c; i++; continue;
    }
    if (depth >= 0) {
      if (c === "{") depth++;
      else if (c === "}") { if (!depth) { out += c; i++; value(); const p = stack.pop(); mode = p.mode; depth = p.depth; continue; } depth--; }
    }
    if (c === "/" && s[i + 1] === "*" && i >= suppressUntil) { const e = noCommentEnd ? -1 : s.indexOf("*/", i + 2); if (e < 0) { noCommentEnd = true; out += "/*"; i += 2; continue; } i = e + 2; continue; }
    if (c === "/" && s[i + 1] === "/" && i >= suppressUntil && (i === 0 || /\s/.test(s[i - 1])) && (lineStart(i) || s[i + 2] === " ")) { while (i < n && !EOL.includes(s[i])) i++; continue; }
    if (c === '"' || c === "'") { str(c); continue; }
    if (c === "`") { out += c; i++; stack.push({ mode, depth }); mode = "t"; continue; }
    if (c === "/" && s[i + 1] !== "/" && s[i + 1] !== "*" && regexAllowed()) { // a regular-expression literal: read as text, a "/" inside a [...] class does not end it
      const e = regexEnd(i);
      if (e < 0 && !ambiguous) { let k = i + 1; while (k < n && !EOL.includes(s[k])) k++; out += s.slice(i, k); i = k; value(); continue; }
      if (e >= 0) {
        // after a closing bracket or a postfix operator the slash may also be a division: when the two readings could disagree about a comment or a quote, nothing on the line is treated as a comment
        const span = s.slice(i + 1, e);
        const split = ambiguous && (span.includes("/*") || /['"`{}$]/.test(span) || /^[A-Za-z]*\s*[*\/]/.test(s.slice(e, e + 64)));
        if (!split) { out += s.slice(i, e); i = e; value(); continue; }
        let k = i; while (k < n && !EOL.includes(s[k])) k++;
        suppressUntil = k;
      }
    }
    out += c; i++; note(c);
  }
  return out;
}
let bad = 0;
const fail = (file, msg) => { bad++; console.error(`  x ${file}: ${msg}`); };

for (const f of js("lib")) {
  const src = strip(readFileSync(join(root, f), "utf8"));
  if (/from\s+["']\.\.\/(ui|core|design|design-defaults)\//.test(src) || /from\s+["']\.\.\/app\.js/.test(src)) fail(f, "lib must not import ui/, core/, design/ or app.js");
  if (/\bh\(\s*["']|innerHTML|\.append\(|appendChild/.test(src.replace(/document\.head\.append\(s\)/g, ""))) fail(f, "lib must not build UI");
}
const noNetwork = /\bfetch\s*\(|XMLHttpRequest|\/api\/v1|localStorage|sessionStorage|document\.cookie/;
for (const f of js("ui")) {
  const src = strip(readFileSync(join(root, f), "utf8"));
  if (noNetwork.test(src)) fail(f, "ui must go through lib/ (no fetch / storage / API paths)");
  if (/from\s+["']\.\.\/lib\/(api|session|upload|catalog|orders|members|reports|team|dashboard)\.js["']/.test(src) || /from\s+["']\.\.\/core\//.test(src)) fail(f, "ui may only import lib/design.js, lib/dates.js and lib/perm.js");
}
for (const f of [...js("core"), "app.js"]) {
  const src = strip(readFileSync(join(root, f), "utf8"));
  if (noNetwork.test(src)) fail(f, "core must go through lib/ (no fetch / storage / API paths)");
  if (/from\s+["']\.\.?\/(?:\.\.\/)?(design|design-defaults)\//.test(src)) fail(f, "the core never imports the design layer statically (lib/design.js loads it)");
}
// ── the settings modules (D31, O8) ──
const SETTINGS_BANNED = new Set(["console", "localStorage", "sessionStorage", "indexedDB", "caches", "cookie", "cookieStore", "openDatabase", "eval", "Function", "fetch", "XMLHttpRequest", "sendBeacon",
  "WebSocket", "EventSource", "BroadcastChannel", "postMessage", "history", "location", "URLSearchParams", "importScripts", "Worker", "SharedWorker", "Reflect", "Proxy", "constructor", "__proto__", "defaultView", "ownerDocument", "contentWindow", "Image", "open"]);
const GLOBALS = new Set(["window", "globalThis", "self", "top", "parent", "frames"]);
const settingsFiles = [...["core/settings.js", "lib/shop-settings.js", "lib/ecpay.js", "lib/publish-hook.js"], ...js("ui").map((f) => f.split(sep).join("/")).filter((f) => f.startsWith("ui/settings") && f.endsWith(".js"))]
  .filter((f) => existsSync(join(root, f)));
for (const f of settingsFiles) {
  const { readings, tooAmbiguous } = lexAll(readFileSync(join(root, f), "utf8"));
  if (tooAmbiguous) { fail(f, `a settings module is too ambiguous to scan (line ${tooAmbiguous.line}): rewrite it`); continue; }
  const seen = new Set();
  const say = (m) => { if (!seen.has(m)) { seen.add(m); fail(f, m); } };
  const inLib = f.startsWith("lib/");
  for (const toks of readings) {
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i], v = toks[i + 1], w = toks[i + 2];
      if (t.t === "id" && SETTINGS_BANNED.has(t.v)) say(`settings modules may not use ${t.v} (secrets must never reach a log, storage or the URL; D31)`);
      if ((t.t === "str" || t.t === "tpl") && SETTINGS_BANNED.has(t.v.trim())) say(`settings modules may not name ${t.v.trim()} in a string (computed access to a banned name)`);
      if (t.t === "id" && GLOBALS.has(t.v) && v && v.t === "punct" && v.v === "[") say("settings modules may not reach a global by a computed name (window[...])");
      if (t.t === "id" && t.v === "import" && v && v.t === "punct" && v.v === "(") say("settings modules may not use dynamic import()");
      if (t.t === "id" && t.v === "import" && v && v.t === "punct" && v.v === ".") say("settings modules may not use import.meta");
      if (t.t === "id" && t.v === "JSON" && v && v.v === "." && w && w.v === "stringify" && !inLib) say("JSON.stringify is allowed only in lib/ (the request body is built there)");
      if (t.t === "str" && toks[i - 1] && ((toks[i - 1].t === "id" && toks[i - 1].v === "from") || (toks[i - 1].t === "id" && toks[i - 1].v === "import"))) {
        if (t.v.split("/").some((seg) => seg === "design" || seg === "design-defaults")) say(`settings modules never import the design layer (${t.v})`);
        else if (!t.v.startsWith("./") && !t.v.startsWith("../")) say(`settings modules import only relative core modules (${t.v})`);
      }
    }
  }
}
for (const f of ["config-loader.js", "config.js", "index.html"]) {
  if (existsSync(join(root, f)) && /<script>(?!\s*<)|onerror=|onclick=/.test(readFileSync(join(root, f), "utf8"))) fail(f, "no inline scripts or inline handlers (keeps script-src 'self' possible)");
}
if (bad) { console.error(`${bad} layer violation(s)`); process.exit(1); }
console.log("layers ok");
