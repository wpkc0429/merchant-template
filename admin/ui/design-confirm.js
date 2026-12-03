// The CONFIRM dialog of an escalated request (CORE-DRAWN, v0.12.0, docs/DECISIONS.md D36): core/design-actions.js openEscalationConfirm opens it with a model built from
// data the core read itself; the design layer passes nothing in and gets no element back. It is drawn in a CLOSED shadow root (ui/kit.js showCoreDialog), so the design's CSS
// cannot restyle or hide it. Everything displayed is a text node: the AI's explanation is DATA (textContent, line breaks kept), and the sentence that says what the button does
// (nothing goes live, the owner still approves later) is CORE text (lib/fixed-text.js `ec.*`, no copy key), so the explanation cannot claim another outcome. Confirming is not an
// irreversible action (nothing is published), so there is no fixed warning and no waiting delay; it still needs a real click (the dialog ignores synthetic events) and the dialog
// must be shown at its normal scale (the `guard` of the confirm button).
import { h, takeCoreUi, textarea } from "./kit.js";

const { showCoreDialog } = takeCoreUi(); // boot phase only (lib/boot.js, D19)
import { coreText as ct } from "../lib/fixed-text.js";

/**
 * Opens the dialog; resolves when it is closed. model: {explanation, canConfirm, cannotReason}. handlers.confirm({note}) -> {kind: "done", message} | {kind: "error", message} |
 * {kind: "reload", message} (the request is no longer confirmable: the confirm button goes away, the person can only close).
 */
export function showEscalationConfirm(model, handlers) {
  return new Promise((resolve) => {
    const alertBox = h("div", { class: "dlg-ec__alert", role: "alert", tabindex: "-1", hidden: true, "data-testid": "confirm-ec-alert" });
    const note = textarea({ maxlength: 500, rows: 3, id: "dlg-ec-note", "data-testid": "confirm-ec-note", "aria-describedby": "dlg-ec-notehint" });
    const explanation = h("p", { class: "dlg-ec__text", "data-testid": "confirm-ec-text" }, model.explanation || ct("ec.noExplain"));
    const content = h("div", { class: "dlg-ec" },
      alertBox,
      h("h3", {}, ct("ec.explain")), explanation,
      h("p", { class: "dlg-ec__result", "data-testid": "confirm-ec-result" }, ct("ec.result")),
      model.canConfirm
        ? h("div", { class: "field" }, h("label", { class: "field__label", for: "dlg-ec-note" }, ct("ec.noteLabel")), note, h("p", { class: "field__hint", id: "dlg-ec-notehint" }, ct("ec.noteHint")))
        : h("p", { class: "notice", "data-testid": "confirm-ec-cannot" }, model.cannotReason));
    const say = (msg) => { alertBox.textContent = msg || ""; alertBox.hidden = !msg; if (msg) alertBox.focus(); };
    let yesBtn = null;
    const actions = model.canConfirm
      ? [
        { label: ct("ec.no"), kind: "ghost", testid: "confirm-ec-no" },
        { label: ct("ec.yes"), kind: "primary", testid: "confirm-yes", guard: true,
          onClick: async () => {
            say("");
            const r = await handlers.confirm({ note: note.value });
            if (r.kind === "done") return undefined; // closes the dialog
            say(r.message);
            if (r.kind === "reload" && yesBtn) { yesBtn.disabled = true; yesBtn.hidden = true; }
            return false; // stay open: the person reads why
          } },
      ]
      : [{ label: ct("ec.close"), kind: "ghost", testid: "confirm-ec-close" }];
    const { dialog } = showCoreDialog({ title: ct("ec.title"), content, actions, wide: true, onClose: () => resolve() });
    dialog.classList.add("dlg--confirm");
    dialog.setAttribute("aria-label", ct("ec.title"));
    yesBtn = dialog.querySelector('[data-testid="confirm-yes"]');
  });
}
