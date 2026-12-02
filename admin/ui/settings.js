// The DOM of /settings (CORE, D31): the shop's time zone and admin branding, plus one card per settings area the person may open. Drawn with the safe builder h(); every text
// is core text (lib/fixed-text.js, `st.*`, no copy key) and every value goes in as text or as an input value, never as markup. No storage, no network here (core/settings.js
// is the controller). Styled by the locked styles.css (.settings*), so design tokens and theme.css can theme it, nothing more.
import { h, button, busy, toast, pageHeader } from "./kit.js";
import { coreText } from "../lib/fixed-text.js";
import { plainField } from "./settings-root.js";

/** An error from the controller (always an ActionError with fixed text) -> its message and the per-field messages. */
export const errorParts = (e) => ({ message: e && e.message ? String(e.message) : coreText("st.err.generic"), fields: (e && e.fields) || {} });

export function loadFailedBox(e, retry, testid) {
  return h("div", { class: "state state--error", role: "alert", "data-testid": testid }, h("h3", {}, coreText("st.loadFailed")), h("p", {}, errorParts(e).message), button(coreText("st.retry"), { kind: "ghost", onClick: retry, "data-testid": `${testid}-retry` }));
}
export const spinner = () => h("div", { class: "state state--loading", role: "status" }, h("span", { class: "spinner" }), coreText("st.loading"));

export function settingsPage(ctl) {
  const body = h("div", { class: "settings__body" });
  const root = h("div", { class: "view settings", "data-core": "settings", "data-testid": "settings-page" }, pageHeader(coreText("st.title")), body);
  const ro = ctl.readOnly, editable = ctl.canEdit && !ro;

  function tzForm(cur, repaint) {
    const select = h("select", { class: "input", name: "timezone", "data-testid": "settings-tz", disabled: !editable });
    const names = [...ctl.timezones];
    if (cur.timezone && !names.includes(cur.timezone)) names.unshift(cur.timezone);
    select.append(h("option", { value: "" }, coreText("st.tz.default")), ...names.map((n) => h("option", { value: n }, n)));
    select.value = cur.timezone || "";
    const f = plainField({ label: coreText("st.tz.label"), hint: coreText("st.tz.help"), control: select, id: "st-tz" });
    const now = h("p", { class: "settings__now", "data-testid": "settings-tz-now" }, cur.timezone ? coreText("st.tz.now.shop", { name: cur.timezone }) : coreText("st.tz.now.default", { name: cur.effective.name || "?" }));
    const status = h("p", { class: "settings__status", role: "status", "data-testid": "settings-tz-status" });
    const save = button(coreText("st.tz.save"), { kind: "primary", type: "submit", "data-testid": "settings-tz-save", disabled: !editable });
    return h("form", { class: "settings__form", novalidate: true, "data-testid": "settings-tz-form", onsubmit: async (ev) => {
      ev.preventDefault();
      if (!editable) return;
      f.set(""); status.textContent = "";
      if (select.value === (cur.timezone || "")) { status.textContent = coreText("st.tz.unchanged"); return; }
      await busy(save, async () => {
        try {
          const r = await ctl.saveTimezone(select.value, cur.timezone);
          if (!ctl.alive() || !r) return;
          toast(coreText("st.tz.saved"), "ok");
          repaint(r, "tz");
        } catch (e) { if (!ctl.alive()) return; const p = errorParts(e); f.set(p.fields["/timezone"] || p.message); select.focus(); }
      });
    } }, h("h3", {}, coreText("st.tz.title")), f.wrap, now, h("div", { class: "settings__actions" }, save), status);
  }

  function brandForm(cur, repaint) {
    const mk = (name, value, testid) => h("input", { class: "input", type: "text", name, value, autocomplete: "off", spellcheck: "false", autocapitalize: "off", "data-testid": testid, readonly: !editable, "aria-readonly": !editable ? "true" : null });
    const logo = plainField({ label: coreText("st.brand.logo"), hint: coreText("st.brand.logo.help"), control: mk("logo_url", cur.branding.logo_url, "settings-logo"), id: "st-logo" });
    const primary = plainField({ label: coreText("st.brand.primary"), hint: coreText("st.brand.color.help"), control: mk("primary_color", cur.branding.primary_color, "settings-primary"), id: "st-primary" });
    const accent = plainField({ label: coreText("st.brand.accent"), hint: coreText("st.brand.color.help"), control: mk("accent_color", cur.branding.accent_color, "settings-accent"), id: "st-accent" });
    const status = h("p", { class: "settings__status", role: "status", "data-testid": "settings-brand-status" });
    const general = h("p", { class: "field__error", role: "alert", "data-testid": "settings-brand-error" });
    const save = button(coreText("st.brand.save"), { kind: "primary", type: "submit", "data-testid": "settings-brand-save", disabled: !editable });
    const all = { "/logo_url": logo, "/primary_color": primary, "/accent_color": accent, "/admin_branding": logo, "/admin_branding/logo_url": logo, "/admin_branding/primary_color": primary, "/admin_branding/accent_color": accent };
    return h("form", { class: "settings__form", novalidate: true, "data-testid": "settings-brand-form", onsubmit: async (ev) => {
      ev.preventDefault();
      if (!editable) return;
      for (const f of [logo, primary, accent]) f.set("");
      general.textContent = ""; status.textContent = "";
      await busy(save, async () => {
        try {
          const r = await ctl.saveBranding({ logo_url: logo.input.value, primary_color: primary.input.value, accent_color: accent.input.value });
          if (!ctl.alive() || !r) return;
          toast(coreText("st.brand.saved"), "ok");
          repaint(r, "brand");
        } catch (e) {
          if (!ctl.alive()) return;
          const p = errorParts(e);
          let placed = false;
          for (const [ptr, msg] of Object.entries(p.fields)) if (all[ptr]) { all[ptr].set(msg); placed = true; }
          if (!placed) general.textContent = p.message;
          else (Object.values(all).find((f) => f.error.textContent) || logo).input.focus();
        }
      });
    } }, h("h3", {}, coreText("st.brand.title")), logo.wrap, primary.wrap, accent.wrap, general, h("div", { class: "settings__actions" }, save), status);
  }

  function cancelForm(cur, repaint) {
    const select = h("select", { class: "input", name: "customer_cancel_policy", "data-testid": "settings-cancel", disabled: !editable });
    select.append(...ctl.cancelModes.map((m) => h("option", { value: m }, coreText(`st.cancel.mode.${m}`))));
    select.value = cur.cancelPolicy.mode;
    const f = plainField({ label: coreText("st.cancel.label"), hint: coreText("st.cancel.help"), control: select, id: "st-cancel" });
    const now = h("p", { class: "settings__now", "data-testid": "settings-cancel-now" }, coreText("st.cancel.now", { mode: coreText(`st.cancel.mode.${cur.cancelPolicy.mode}`) }));
    const status = h("p", { class: "settings__status", role: "status", "data-testid": "settings-cancel-status" });
    const save = button(coreText("st.cancel.save"), { kind: "primary", type: "submit", "data-testid": "settings-cancel-save", disabled: !editable });
    return h("form", { class: "settings__form", novalidate: true, "data-testid": "settings-cancel-form", onsubmit: async (ev) => {
      ev.preventDefault();
      if (!editable) return;
      f.set(""); status.textContent = "";
      if (select.value === cur.cancelPolicy.mode) { status.textContent = coreText("st.cancel.unchanged"); return; }
      await busy(save, async () => {
        try {
          const r = await ctl.saveCancelPolicy(select.value);
          if (!ctl.alive() || !r) return;
          toast(coreText("st.cancel.saved"), "ok");
          repaint(r, "cancel");
        } catch (e) { if (!ctl.alive()) return; const p = errorParts(e); f.set(p.fields["/customer_cancel_policy/mode"] || p.message); select.focus(); }
      });
    } }, h("h3", {}, coreText("st.cancel.title")), f.wrap, now, h("div", { class: "settings__actions" }, save), status);
  }

  function cards() {
    const items = [];
    if (ctl.cards.payments) items.push(h("a", { class: "settings__card", href: "#/settings/payments", "data-testid": "settings-card-payments" }, h("strong", {}, coreText("st.card.payments.title")), h("span", { class: "muted" }, coreText("st.card.payments.text"))));
    if (ctl.cards.hook) items.push(h("a", { class: "settings__card", href: "#/settings/publish-hook", "data-testid": "settings-card-hook" }, h("strong", {}, coreText("st.card.hook.title")), h("span", { class: "muted" }, coreText("st.card.hook.text"))));
    return items.length ? h("section", { class: "settings__cards", "data-testid": "settings-cards", "aria-label": coreText("st.cards.title") }, ...items) : "";
  }

  function draw(cur) {
    const tzBox = h("div", { class: "card", "data-testid": "settings-tz-card" });
    const brandBox = h("div", { class: "card", "data-testid": "settings-brand-card" });
    // After a save only the part that was saved is redrawn, so what the person typed in the other form stays.
    // The cancel policy card exists only when the platform sent the policy (an older platform does not: then there is nothing to show or save).
    const cancelBox = cur.cancelPolicy ? h("div", { class: "card", "data-testid": "settings-cancel-card" }) : "";
    const repaint = (r, which) => {
      if (which === "tz") tzBox.replaceChildren(tzForm(r, repaint));
      else if (which === "cancel" && cancelBox && r.cancelPolicy) cancelBox.replaceChildren(cancelForm(r, repaint));
      else brandBox.replaceChildren(brandForm(r, repaint));
    };
    tzBox.append(tzForm(cur, repaint));
    brandBox.append(brandForm(cur, repaint));
    if (cancelBox) cancelBox.append(cancelForm(cur, repaint));
    body.replaceChildren(
      h("p", { class: "settings__intro" }, coreText("st.shop.intro")),
      !ctl.canEdit ? h("p", { class: "notice", "data-testid": "settings-viewonly" }, coreText("st.viewOnly")) : "",
      ro ? h("p", { class: "notice", "data-testid": "settings-readonly" }, coreText("st.readOnly")) : "",
      tzBox, brandBox, cancelBox, cards());
  }

  async function start() {
    body.replaceChildren(spinner());
    try {
      const cur = await ctl.load();
      if (!ctl.alive()) return;
      draw(cur);
    } catch (e) {
      if (!ctl.alive()) return;
      // Even without the shop settings the cards stay reachable: they are separate screens with their own permission.
      body.replaceChildren(loadFailedBox(e, start, "settings-load-error"), cards());
    }
  }
  start();
  return root;
}
