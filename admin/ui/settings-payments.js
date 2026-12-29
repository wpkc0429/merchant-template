// The DOM of /settings/payments (CORE, D31): the shop's ECPay credentials. The merchant id is shown (it is an identifier, not a secret); HashKey and HashIV are WRITE-ONLY: the
// screen shows only "set" or "not set", the two inputs are always empty, and they live in a CLOSED shadow root (ui/settings-root.js) so nothing else on the page can reach them.
// They are cleared after every attempt that reached the platform (success or failure) and when the form is redrawn. The environment (stage / production) is read-only here: it is
// switched by the platform administrator. Every text is core text (lib/fixed-text.js, `st.*`). No storage, no network, no logging here (core/settings.js is the controller).
import { h, button, busy, toast, pageHeader } from "./kit.js";
import { coreText } from "../lib/fixed-text.js";
import { formatDateTime } from "./format.js";
import { secretPanel, secretField } from "./settings-root.js";
import { errorParts, loadFailedBox, spinner } from "./settings.js";

const ENV_KIND = { default: "", stage: "warn", production: "ok" };

export function paymentsPage(ctl) {
  const body = h("div", { class: "settings__body" });
  const root = h("div", { class: "view settings", "data-core": "settings-payments", "data-testid": "payments-page" },
    h("a", { class: "backlink", href: "#/settings", "data-testid": "settings-back" }, coreText("st.back")), pageHeader(coreText("st.pay.title")), body);

  const stateLine = (key, on) => h("li", {}, coreText(key, { state: on ? coreText("st.pay.configured") : coreText("st.pay.notConfigured") }));
  function statusCard(st) {
    return h("section", { class: "card", "data-testid": "payments-status" },
      h("h3", {}, coreText("st.pay.status")),
      h("ul", { class: "settings__facts" },
        h("li", { "data-testid": "payments-merchant" }, `${coreText("st.pay.merchantId")}：${st.merchantId || coreText("st.pay.notConfigured")}`),
        stateLine("st.pay.hashKey.state", st.hashKeySet),
        stateLine("st.pay.hashIv.state", st.hashIvSet),
        st.updatedAt ? h("li", {}, coreText("st.pay.updatedAt", { time: formatDateTime(st.updatedAt) })) : ""));
  }
  function envCard(st) {
    if (!st.environment) return ""; // an older platform does not send the environment: the whole block stays away
    const blockers = st.blockers.length ? h("div", {}, h("h4", {}, coreText("st.pay.blockers.title")), h("ul", { "data-testid": "payments-blockers" }, ...st.blockers.map((b) => h("li", {}, coreText(`st.pay.blocker.${b}`)))))
      : st.environment !== "production" ? h("p", { class: "muted", "data-testid": "payments-blockers-none" }, coreText("st.pay.blockers.none")) : "";
    return h("section", { class: "card", "data-testid": "payments-env" },
      h("h3", {}, coreText("st.pay.env.title")),
      h("p", {}, h("span", { class: `badge ${ENV_KIND[st.environment] ? "badge--" + ENV_KIND[st.environment] : ""}`, "data-testid": "payments-env-badge" }, coreText(`st.pay.env.${st.environment}`)),
        st.checkoutHost ? h("span", { class: "muted", "data-testid": "payments-env-host" }, ` ${coreText("st.pay.env.host", { host: st.checkoutHost })}`) : ""),
      h("p", { class: "muted" }, coreText("st.pay.env.note")),
      st.environment === "production" ? h("p", { class: "notice", "data-testid": "payments-prod-note" }, coreText("st.pay.prod.note")) : "",
      blockers);
  }

  function formCard(st, message, redraw, problem) {
    const first = !(st.hashKeySet && st.hashIvSet);
    const panel = secretPanel();
    if (!panel.closed) return { card: h("section", { class: "card" }, h("p", { class: "notice", "data-testid": "pay-unsupported" }, coreText("st.unsupported"))), mount() {} };
    const merchant = secretField({ label: coreText("st.pay.merchantId"), type: "text", name: "merchant_id", value: st.merchantId, testid: "pay-merchant-id" });
    const key = secretField({ label: coreText("st.pay.hashKey"), hint: first ? coreText("st.pay.secret.first") : coreText("st.pay.secret.help"), name: "hash_key", testid: "pay-hash-key" });
    const iv = secretField({ label: coreText("st.pay.hashIv"), hint: first ? coreText("st.pay.secret.first") : coreText("st.pay.secret.help"), name: "hash_iv", testid: "pay-hash-iv" });
    const choose = h("select", { class: "input", id: "pay-choose", name: "choose_payment", "data-testid": "pay-choose" },
      h("option", { value: "" }, coreText("st.pay.choose.default")), ...[...new Set([...ctl.choosePayment, ...(st.choosePayment ? [st.choosePayment] : [])])].map((c) => h("option", { value: c }, c)));
    choose.value = st.choosePayment || "";
    const chooseError = h("p", { class: "field__error", id: "pay-choose-e", role: "alert", "data-testid": "pay-choose-error" });
    const general = h("p", { class: "field__error", role: "alert", "data-testid": "pay-error" }, problem || "");
    const status = h("p", { class: "sf__status", role: "status", "data-testid": "pay-status" }, message || "");
    const save = button(coreText("st.pay.save"), { kind: "primary", type: "submit", "data-testid": "pay-save" });
    const byPointer = { "/merchant_id": merchant, "/hash_key": key, "/hash_iv": iv };
    const clearSecrets = () => { key.input.value = ""; iv.input.value = ""; };
    const form = h("form", { class: "sf", novalidate: true, autocomplete: "off", "data-testid": "pay-form", onsubmit: async (ev) => {
      ev.preventDefault();
      for (const f of Object.values(byPointer)) f.set("");
      chooseError.textContent = ""; general.textContent = ""; status.textContent = "";
      await busy(save, async () => {
        try {
          const r = await ctl.save({ merchantId: merchant.input.value, hashKey: key.input.value, hashIv: iv.input.value, choosePayment: choose.value }, st);
          if (!ctl.alive()) { clearSecrets(); return; }
          if (r === null) return; // declined (before anything was sent, or after the platform refused and stored nothing): what was typed stays
          clearSecrets();
          toast(coreText("st.pay.saved"), "ok");
          redraw(r, coreText("st.pay.saved"));
        } catch (e) {
          if (e && e.reason !== "invalid_input") clearSecrets(); // it reached (or may have reached) the platform: nothing typed stays in the page
          if (!ctl.alive()) return;
          const p = errorParts(e);
          if (e && e.reason === "changed") { // somebody else saved meanwhile: show what is stored now
            let now = null;
            try { now = await ctl.load(); } catch { /* the sentence is said on the form as it is */ }
            if (!ctl.alive()) return;
            if (now) { draw(now, "", p.message); return; }
          }
          let placed = false;
          for (const [ptr, f] of Object.entries(byPointer)) if (p.fields[ptr]) { f.set(p.fields[ptr]); placed = true; }
          if (p.fields["/choose_payment"]) { chooseError.textContent = p.fields["/choose_payment"]; placed = true; }
          if (!placed) general.textContent = p.message;
          const bad = Object.values(byPointer).find((f) => f.error.textContent);
          if (bad) bad.input.focus();
        }
      });
    } },
      merchant.wrap, key.wrap, iv.wrap,
      h("div", { class: "field" }, h("label", { class: "field__label", for: "pay-choose" }, coreText("st.pay.choose")), choose, chooseError),
      general, h("div", { class: "sf__actions" }, save), status);
    panel.root.append(form);
    const card = h("section", { class: "card", "data-testid": "payments-form-card" }, h("p", { class: "muted" }, coreText("st.pay.intro")));
    if (st.environment === "production") card.append(h("p", { class: "notice" }, coreText("st.pay.prod.note")));
    return { card, mount: () => panel.attach(card) }; // mounted once the card is in the page: the panel reads the design's tokens from its computed style
  }

  function draw(st, message = "", problem = "") {
    const f = formCard(st, message, draw, problem);
    body.replaceChildren(statusCard(st), envCard(st), f.card);
    f.mount();
  }

  async function start() {
    if (ctl.readOnly) { body.replaceChildren(h("p", { class: "notice", "data-testid": "payments-preview" }, coreText("st.pay.preview"))); return; } // nothing is requested from a preview host
    body.replaceChildren(spinner());
    try {
      const st = await ctl.load();
      if (!ctl.alive()) return;
      draw(st);
    } catch (e) {
      if (!ctl.alive()) return;
      body.replaceChildren(loadFailedBox(e, start, "payments-load-error"));
    }
  }
  start();
  return root;
}
