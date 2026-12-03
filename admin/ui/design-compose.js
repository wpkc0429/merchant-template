// The DOM of the AI edit submit page (CORE, v0.12.0, D36). Drawn with the safe builder h(); every text is core text (lib/fixed-text.js `dc.*`, no copy key) and the
// person's words only ever go in as a textarea value, never as markup. No storage, no network here (core/design-compose.js is the controller). Styled by the locked
// styles.css (.compose*), so design tokens and theme.css can theme it, nothing more. The submit bar sticks to the bottom on a phone (above the keyboard, safe-area aware).
import { h, button, toast, pageHeader } from "./kit.js";
import { coreText } from "../lib/fixed-text.js";

const ID = { text: "dc-text", help: "dc-help", count: "dc-count", err: "dc-error" };

export function composePage(ctl) {
  const body = h("div", { class: "compose__body" });
  const root = h("div", { class: "view compose", "data-core": "design-compose", "data-testid": "compose-page" },
    h("a", { class: "dh-back compose__back", href: "#/design", "data-testid": "compose-back" }, coreText("dc.back")),
    pageHeader(coreText("dc.title")), body);

  const spinner = () => h("div", { class: "state state--loading", role: "status" }, h("span", { class: "spinner" }), coreText("dc.loading"));
  const loadFailed = (e) => h("div", { class: "state state--error", role: "alert", "data-testid": "compose-load-error" },
    h("h3", {}, coreText("dc.loadFailed")), h("p", {}, e && e.message ? e.message : coreText("dc.err.load")), button(coreText("dc.retry"), { kind: "ghost", onClick: start, "data-testid": "compose-retry" }));
  const notice = (testid, title, text, ...extra) => h("section", { class: "card compose__notice", "data-testid": testid }, h("h2", { class: "compose__notice-title" }, title), h("p", {}, text), ...extra);

  function form(from) {
    const ro = ctl.readOnly;
    const input = h("textarea", { class: "input input--area compose__text", id: ID.text, name: "request_text", rows: 7, spellcheck: "false", "data-testid": "compose-text",
      "aria-describedby": `${ID.help} ${ID.count}`, readonly: ro, "aria-readonly": ro ? "true" : null });
    input.value = ctl.draft() || from || "";
    const counter = h("span", { class: "compose__count", id: ID.count, "data-testid": "compose-count" });
    const error = h("div", { class: "field__error compose__error", id: ID.err, role: "alert", "data-testid": "compose-error" });
    const submit = button(coreText("dc.submit"), { kind: "primary", type: "submit", "data-testid": "compose-submit", disabled: ro });
    let sending = false;

    const paint = () => {
      const n = ctl.length(input.value);
      counter.textContent = coreText("dc.counter", { n, max: ctl.max });
      counter.setAttribute("aria-label", coreText("dc.counter.aria", { n, max: ctl.max }));
      counter.classList.toggle("is-over", n > ctl.max);
    };
    const setError = (msg, extra) => {
      error.replaceChildren(...(msg ? [h("p", {}, msg), ...(extra ? [extra] : [])] : []));
      if (msg) { input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", `${ID.help} ${ID.count} ${ID.err}`); }
      else { input.removeAttribute("aria-invalid"); input.setAttribute("aria-describedby", `${ID.help} ${ID.count}`); }
    };
    const setSending = (on) => {
      sending = on;
      submit.disabled = on || ro;
      submit.textContent = on ? coreText("dc.submitting") : coreText("dc.submit");
      submit.classList.toggle("is-busy", on);
      input.readOnly = on || ro;
      input.setAttribute("aria-busy", on ? "true" : "false");
      for (const c of chips) c.disabled = on || ro;
    };

    const chips = [1, 2, 3].map((n) => button(coreText(`dc.ex.${n}`), { kind: "ghost", small: true, "data-testid": `compose-ex-${n}`, disabled: ro,
      onClick: () => { if (sending) return; input.value = coreText(`dc.ex.${n}`); ctl.setDraft(input.value); setError(""); paint(); input.focus(); } }));

    async function send() {
      if (sending || ro) return;
      const v = ctl.validate(input.value);
      if (!v.ok) { setError(v.message); input.focus(); return; }
      setError("");
      setSending(true);
      try {
        const r = await ctl.submit(input.value);
        if (!ctl.alive()) return;
        toast(coreText("dc.sent"), "ok");
        ctl.go(`/design/${r.requestId}`);
      } catch (e) {
        if (!ctl.alive()) return;
        // The text stays in the box. A request that is already running gets a link to it (the controller's load() found it on page open; the service says it again here).
        const link = e && e.reason === "request_in_progress" ? h("a", { class: "btn btn--ghost", href: "#/design?site=admin", "data-testid": "compose-active-link" }, coreText("dc.active.go")) : null;
        setError(e && e.message ? e.message : coreText("dc.err.generic"), link);
        setSending(false);
        error.scrollIntoView({ block: "nearest" });
      }
    }
    input.addEventListener("input", () => { ctl.setDraft(input.value); paint(); if (error.textContent) setError(""); });
    paint();
    return h("form", { class: "compose__form", novalidate: true, "data-testid": "compose-form", onsubmit: (ev) => { ev.preventDefault(); send(); } },
      h("p", { class: "compose__lead", "data-testid": "compose-lead" }, coreText("dc.lead")),
      h("p", { class: "badge compose__site", "data-testid": "compose-site" }, coreText("dc.site")),
      h("div", { class: "field" },
        h("label", { class: "field__label compose__label", for: ID.text }, coreText("dc.label")), input,
        h("div", { class: "compose__meta" }, h("p", { class: "field__hint", id: ID.help, "data-testid": "compose-privacy" }, coreText("dc.privacy")), counter), error),
      h("div", { class: "compose__examples", role: "group", "aria-label": coreText("dc.examples") }, h("span", { class: "field__hint" }, coreText("dc.examples")), h("div", { class: "compose__chips" }, ...chips)),
      h("p", { class: "notice", "data-testid": "compose-flow" }, coreText("dc.flow")),
      ro ? h("p", { class: "notice", "data-testid": "compose-readonly" }, coreText("pv.readOnly")) : "",
      h("div", { class: "savebar compose__bar", "data-testid": "compose-bar" }, submit));
  }

  async function start() {
    body.replaceChildren(spinner());
    try {
      if (!ctl.canSubmit()) { body.replaceChildren(notice("compose-owner-only", coreText("dc.owner.title"), coreText("dc.owner.text"))); return; }
      const s = await ctl.load();
      if (!ctl.alive()) return;
      if (!s.enabled) { body.replaceChildren(notice("compose-disabled", coreText("dc.disabled.title"), coreText("dc.disabled.text"))); return; }
      if (s.active) {
        body.replaceChildren(notice("compose-active", coreText("dc.active.title"), coreText("dc.active.text"),
          h("a", { class: "btn btn--primary", href: `#/design/${s.active.id}`, "data-testid": "compose-active-go" }, coreText("dc.active.go"))));
        return;
      }
      body.replaceChildren(h("section", { class: "card compose__card" }, form(s.from)));
    } catch (e) {
      if (!ctl.alive()) return;
      body.replaceChildren(loadFailed(e));
    }
  }
  start();
  return root;
}
