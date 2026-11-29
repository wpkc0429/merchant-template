// The core's confirmation primitive for actions and core-owned screens (moved out of core/actions.js in D31 so core/settings.js uses the SAME function).
// Confirmation = editable wording from copy (title, lead-in text, button labels) + the core's FIXED warning for the
// irreversible actions (core/warnings.js; not a copy key, so a design cannot weaken or remove it). `key` is
// "confirm.<id>"; an id in WARNED_CONFIRMS always renders its fixed warning, any other id is a plain confirm
// whose message is the copy key `.message`. The ids in CORE_CONFIRM_IDS have CORE-OWNED title and button labels (no copy key at all).
import { t } from "../lib/design.js";
import { takeCoreUi } from "../ui/kit.js";
import { coreText, CORE_CONFIRM_IDS } from "../lib/fixed-text.js";
import { fixedWarning, WARNED_CONFIRMS } from "./warnings.js";

const { confirmDialog } = takeCoreUi(); // boot phase only (lib/boot.js, D19)

export const ask = (key, params, { danger = true, cancelKey, textKey, detail = "" } = {}) => {
  const id = key.split(".")[1];
  // The design-history confirmations (approve / reject / cancel / revert) and the settings ones (D31) have CORE-OWNED title, button labels and decline label: no copy key
  // exists for them (lib/fixed-text.js), so a design cannot relabel the real button or retitle the dialog.
  const core = CORE_CONFIRM_IDS.includes(id);
  const warned = WARNED_CONFIRMS.includes(id);
  return confirmDialog({
    title: core ? coreText(`cf.${id}.title`, params) : t(`${key}.title`, params),
    message: core ? "" : t(warned ? (textKey || `${key}.text`) : `${key}.message`, params),
    ...(warned ? { warning: fixedWarning(id, params) } : {}),
    ...(detail ? { detail: String(detail) } : {}),
    confirmText: core ? coreText(`cf.${id}.yes`, params) : t(`${key}.yes`, params),
    ...(core ? { cancelText: coreText("cf.no") } : cancelKey ? { cancelText: t(cancelKey) } : {}), danger,
  });
};
