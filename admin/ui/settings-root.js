// Shared pieces of the settings screens (CORE, docs/DECISIONS.md D31): the closed-shadow-root panel that holds the secret inputs (HashKey, HashIV, the hook URL) and the
// small field helpers. No storage, no network, no logging here (scripts/check-layers.mjs enforces it for ui/settings*.js).
//
// WHY A CLOSED ROOT. While a person types a secret, the <input> exists in the page. In a closed shadow root nothing else on the page can get hold of it: no
// document.querySelector, no `shadowRoot` property, no event target (events are retargeted to the host element). The text inside is also styled like the core dialogs,
// so the design's CSS cannot restyle or hide the fields. One more leak remains: keyboard, input and clipboard events are COMPOSED, they leave the root and can be heard on
// `window` in the capture phase (a keylogger). The listeners below are registered ONCE, while the core is evaluated (before any design module is imported), at the
// window in the capture phase, and stop events whose retargeted target is one of our hosts: they run before any listener a later module can add. Typing still works
// (a default action is not stopped); the settings code does not rely on `input` or `keydown` events of those fields (it reads the values on submit).
import { h, coreRoot } from "./kit.js";

const hosts = new WeakSet();
const SHIELDED = ["keydown", "keyup", "keypress", "beforeinput", "input", "paste", "copy", "cut", "compositionstart", "compositionupdate", "compositionend", "change", "select", "textInput", "dragstart", "drag", "dragend", "drop"];
const stop = (ev) => { if (hosts.has(ev.target)) ev.stopImmediatePropagation(); };
if (typeof window !== "undefined" && typeof window.addEventListener === "function") for (const type of SHIELDED) window.addEventListener(type, stop, true);

/** A secret panel: {host, root, closed, attach(parent)}. `host` is registered so its events are shielded. */
export function secretPanel() {
  const p = coreRoot();
  hosts.add(p.host);
  return p;
}

const ids = { n: 0 };
/** A labelled field for a secret panel: {wrap, input, error, set(message)}. `hint` and `error` are wired with aria-describedby. */
export function secretField({ label, hint, type = "password", name, value = "", testid, maxLength, readonly = false }) {
  const n = ++ids.n;
  const iid = `sf-${n}`, hid = `sf-h-${n}`, eid = `sf-e-${n}`;
  const input = h("input", { class: "input", id: iid, name, type, value, autocomplete: type === "password" ? "new-password" : "off", "data-lpignore": "true", "data-1p-ignore": "true", spellcheck: "false", autocapitalize: "off", autocorrect: "off", "data-testid": testid,
    "aria-describedby": hint ? hid : null, maxlength: maxLength ? String(maxLength) : null, readonly, "aria-readonly": readonly ? "true" : null });
  const error = h("p", { class: "field__error", id: eid, role: "alert", "data-testid": testid ? `${testid}-error` : null });
  const wrap = h("div", { class: "field" }, h("label", { class: "field__label", for: iid }, label), input, hint ? h("p", { class: "field__hint", id: hid }, hint) : "", error);
  const set = (message) => {
    error.textContent = message || "";
    if (message) { input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", hint ? `${hid} ${eid}` : eid); }
    else { input.removeAttribute("aria-invalid"); if (hint) input.setAttribute("aria-describedby", hid); else input.removeAttribute("aria-describedby"); }
  };
  return { wrap, input, error, set };
}

/** A plain field (light DOM) with its label, hint and error line: {wrap, input, error, set(message)}. `control` is the input / select element. */
export function plainField({ label, hint, control, id }) {
  const hid = `${id}-h`, eid = `${id}-e`;
  control.id = id;
  const error = h("p", { class: "field__error", id: eid, role: "alert" });
  if (hint) control.setAttribute("aria-describedby", hid);
  const wrap = h("div", { class: "field" }, h("label", { class: "field__label", for: id }, label), control, hint ? h("p", { class: "field__hint", id: hid }, hint) : "", error);
  const set = (message) => {
    error.textContent = message || "";
    if (message) { control.setAttribute("aria-invalid", "true"); control.setAttribute("aria-describedby", hint ? `${hid} ${eid}` : eid); }
    else { control.removeAttribute("aria-invalid"); if (hint) control.setAttribute("aria-describedby", hid); else control.removeAttribute("aria-describedby"); }
  };
  return { wrap, input: control, error, set };
}
