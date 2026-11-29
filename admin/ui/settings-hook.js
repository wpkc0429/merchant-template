// The DOM of /settings/publish-hook (CORE, D31): the content publish hook. The URL is a credential: it is typed into an input in a CLOSED shadow root (ui/settings-root.js), goes
// to the platform once and is cleared; the screen shows only the host and a masked tail the platform returns. The signing secret of a rotation is shown ONCE in a core dialog
// (closed shadow root as well) with a copy button and is wiped when the dialog closes: it is never stored, never written to the page outside that dialog. Every text is core text
// (lib/fixed-text.js, `st.*`). No storage, no network, no logging here (core/settings.js is the controller).
import { h, button, busy, toast, pageHeader, takeCoreUi } from "./kit.js";
import { coreText } from "../lib/fixed-text.js";
import { formatDateTime } from "./format.js";
import { secretPanel, secretField } from "./settings-root.js";
import { errorParts, loadFailedBox, spinner } from "./settings.js";

const { showCoreDialog } = takeCoreUi(); // boot phase only (lib/boot.js, D19)

const STATUS_KEYS = ["ok", "http_error", "timeout", "blocked", "network_error", "not_allowed", "rate_limited"];
const REASON_KEYS = ["manual", "consecutive_failures"];
const statusLabel = (s) => coreText(`st.hook.status.${STATUS_KEYS.includes(s) ? s : "other"}`);
const EMPTY = Object.freeze({ configured: false, enabled: false, host: "", urlMasked: "", lastStatus: "", lastHttpStatus: 0, lastAttemptAt: "", lastSuccessAt: "", consecutiveFailures: 0, disabledReason: "", failed: false, pending: false, dailyCount: 0, dailyCap: 0 });

/** Shows the new signing secret ONCE. The text lives in this dialog only; closing it wipes it. */
function showSecret(secret) {
  let text = secret;
  const code = h("pre", { class: "dlg__detail mono", "data-testid": "hook-secret", tabindex: "0" }, text);
  const msg = h("p", { class: "dlg__msg", role: "status", "data-testid": "hook-secret-status" });
  showCoreDialog({
    title: coreText("st.hook.secret.title"),
    content: h("div", {}, h("p", { class: "dlg__msg" }, coreText("st.hook.secret.once")), code, msg),
    actions: [
      { label: coreText("st.hook.secret.copy"), kind: "primary", close: false, testid: "hook-secret-copy",
        onClick: async () => {
          try { await navigator.clipboard.writeText(text); msg.textContent = coreText("st.hook.secret.copied"); } catch { msg.textContent = coreText("st.hook.secret.copyFail"); }
          return false; // stay open
        } },
      { label: coreText("st.hook.secret.close"), kind: "ghost", testid: "hook-secret-close" },
    ],
    onClose: () => { text = ""; code.textContent = ""; msg.textContent = ""; },
  });
}

export function hookPage(ctl) {
  const body = h("div", { class: "settings__body" });
  const root = h("div", { class: "view settings", "data-core": "settings-hook", "data-testid": "hook-page" },
    h("a", { class: "backlink", href: "#/settings", "data-testid": "settings-back" }, coreText("st.back")), pageHeader(coreText("st.hook.title")), body);

  function facts(st) {
    if (!st.configured) return h("p", { class: "muted", "data-testid": "hook-none" }, coreText("st.hook.none"));
    const li = (testid, text) => h("li", { "data-testid": testid }, text);
    return h("ul", { class: "settings__facts", "data-testid": "hook-facts" },
      li("hook-host", coreText("st.hook.host", { host: st.host })),
      li("hook-masked", coreText("st.hook.masked", { masked: st.urlMasked })),
      li("hook-enabled", st.enabled ? coreText("st.hook.enabled") : coreText("st.hook.disabled")),
      li("hook-last", coreText("st.hook.last", { status: st.lastStatus ? statusLabel(st.lastStatus) : coreText("st.hook.never") })),
      st.lastAttemptAt ? li("hook-last-at", coreText("st.hook.lastAt", { time: formatDateTime(st.lastAttemptAt) })) : "",
      st.lastSuccessAt ? li("hook-last-ok", coreText("st.hook.lastOk", { time: formatDateTime(st.lastSuccessAt) })) : "",
      st.consecutiveFailures ? li("hook-failures", coreText("st.hook.failures", { n: st.consecutiveFailures })) : "",
      st.dailyCap ? li("hook-daily", coreText("st.hook.daily", { n: st.dailyCount, cap: st.dailyCap })) : "",
      st.disabledReason ? li("hook-reason", coreText("st.hook.reason", { reason: coreText(`st.hook.reason.${REASON_KEYS.includes(st.disabledReason) ? st.disabledReason : "other"}`) })) : "",
      st.pending ? li("hook-pending", coreText("st.hook.pending")) : "");
  }

  function statusCard(st, message, redraw) {
    const status = h("p", { class: "settings__status", role: "status", "data-testid": "hook-status" }, message || "");
    const err = h("p", { class: "field__error", role: "alert", "data-testid": "hook-error" });
    const run = (btn, fn) => busy(btn, async () => {
      status.textContent = ""; err.textContent = "";
      try { await fn(); } catch (e) { if (ctl.alive()) err.textContent = errorParts(e).message; }
    });
    const fresh = async (fallback) => { try { return await ctl.load(); } catch { return fallback; } };
    const mk = (label, testid, fn, kind = "ghost") => { const b = button(label, { kind, "data-testid": testid }); b.addEventListener("click", () => run(b, () => fn(b))); return b; };
    const actions = [];
    if (st.configured) {
      const toggle = st.enabled ? mk(coreText("st.hook.disable"), "hook-disable", async () => { const r = await ctl.setEnabled(false); if (ctl.alive()) redraw(r, coreText("st.hook.toggled")); })
        : mk(st.failed ? coreText("st.hook.reenable") : coreText("st.hook.enable"), "hook-enable", async () => { const r = await ctl.setEnabled(true); if (ctl.alive()) redraw(r, coreText("st.hook.toggled")); }, st.failed ? "primary" : "ghost");
      actions.push(toggle,
        mk(coreText("st.hook.test"), "hook-test", async () => {
          const r = await ctl.test();
          if (!ctl.alive()) return;
          const t = r.ok ? coreText("st.hook.test.ok", { code: r.httpStatus }) : coreText("st.hook.test.fail", { status: statusLabel(r.result), code: r.httpStatus });
          redraw(await fresh(st), t);
        }),
        mk(coreText("st.hook.fire"), "hook-fire", async () => {
          const r = await ctl.fire();
          if (!ctl.alive() || r === null) return;
          const t = r.ok ? coreText("st.hook.fire.ok", { code: r.httpStatus }) : coreText("st.hook.fire.fail", { status: statusLabel(r.result), code: r.httpStatus });
          redraw(await fresh(st), t);
        }),
        mk(coreText("st.hook.rotate"), "hook-rotate", async () => {
          const secret = await ctl.rotate();
          if (!ctl.alive() || secret === null) return;
          showSecret(secret);
        }),
        mk(coreText("st.hook.remove"), "hook-remove", async () => {
          const done = await ctl.remove();
          if (!ctl.alive() || !done) return;
          toast(coreText("st.hook.removed"), "ok");
          redraw(EMPTY, coreText("st.hook.removed"));
        }, "danger-ghost"));
    }
    return h("section", { class: "card", "data-testid": "hook-status-card" },
      h("p", { class: "muted" }, coreText("st.hook.intro")),
      facts(st),
      st.configured && st.failed ? h("p", { class: "notice", "data-testid": "hook-failed" }, coreText("st.hook.failed")) : "",
      actions.length ? h("div", { class: "settings__actions" }, ...actions) : "", err, status);
  }

  function formCard(st, redraw) {
    const panel = secretPanel();
    const url = secretField({ label: coreText("st.hook.url.label"), hint: coreText("st.hook.url.help"), type: "password", name: "hook_url", testid: "hook-url" });
    const err = h("p", { class: "field__error", role: "alert", "data-testid": "hook-url-general" });
    const save = button(coreText("st.hook.set"), { kind: "primary", type: "submit", "data-testid": "hook-set" });
    const show = button(coreText("st.hook.url.show"), { kind: "ghost", small: true, "data-testid": "hook-url-toggle", "aria-pressed": "false" });
    show.addEventListener("click", () => {
      const reveal = url.input.type === "password";
      url.input.type = reveal ? "text" : "password";
      show.textContent = reveal ? coreText("st.hook.url.hide") : coreText("st.hook.url.show");
      show.setAttribute("aria-pressed", reveal ? "true" : "false");
    });
    const form = h("form", { class: "sf", novalidate: true, autocomplete: "off", "data-testid": "hook-form", onsubmit: async (ev) => {
      ev.preventDefault();
      url.set(""); err.textContent = "";
      await busy(save, async () => {
        try {
          const r = await ctl.setUrl(url.input.value);
          if (!ctl.alive()) { url.input.value = ""; return; }
          if (r === null) return; // declined: nothing was sent, what was typed stays
          url.input.value = "";
          toast(coreText("st.hook.set.saved"), "ok");
          redraw(r, coreText("st.hook.set.saved"));
        } catch (e) {
          if (e && e.reason !== "invalid_input") url.input.value = ""; // it reached the platform: nothing typed stays in the page
          if (!ctl.alive()) return;
          const p = errorParts(e);
          if (p.fields["/url"]) { url.set(p.fields["/url"]); url.input.focus(); } else err.textContent = p.message;
        }
      });
    } }, url.wrap, h("div", { class: "sf__row" }, show),
      err, h("div", { class: "sf__actions" }, save));
    panel.root.append(form);
    return { card: h("section", { class: "card", "data-testid": "hook-form-card" }), mount(parent) { panel.attach(parent); } };
  }

  function draw(st, message = "") {
    const f = formCard(st, draw);
    body.replaceChildren(statusCard(st, message, draw), f.card);
    f.mount(f.card);
  }

  async function start() {
    if (ctl.readOnly) { body.replaceChildren(h("p", { class: "notice", "data-testid": "hook-preview" }, coreText("st.hook.preview"))); return; } // nothing is requested from a preview host
    body.replaceChildren(spinner());
    try {
      const st = await ctl.load();
      if (!ctl.alive()) return;
      draw(st);
    } catch (e) {
      if (!ctl.alive()) return;
      body.replaceChildren(loadFailedBox(e, start, "hook-load-error"));
    }
  }
  start();
  return root;
}
