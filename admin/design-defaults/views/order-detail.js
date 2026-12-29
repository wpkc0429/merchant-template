// Order detail: gift message first (staff write the card from it), delivery, items, amounts,
// payment, shipments with their actions, and the timeline. Actions are offered by permission AND by
// state here, but the CORE re-checks permission, state, validation and shows the confirmation dialog for
// every irreversible one (ctx.actions.*); the API remains the authority.
import { orderChips, paymentChip, shipmentLabel, paymentRecordLabel, deliveryLabel, shippingAddressText } from "../parts/order-parts.js";

const sizeOf = (sku) => (/-(S|M|L)$/.exec(sku || "") || [])[1] || "";

export default async function orderDetail(root, ctx) {
  const { h, clear, button, input, textarea, select, field, applyFieldErrors, setFieldError, pageHeader, card, toast, showDialog, loading, errorState, badge } = ctx.ui;
  const { t, can, data, logic, format, actions, errorMessage, enums } = ctx;
  const id = Number(ctx.route.params.id);

  const kv = (k, v, attrs) => h("div", { class: "kv", ...(attrs || {}) }, h("span", { class: "kv__k" }, k), h("span", { class: "kv__v" }, v));
  const ERR_SHIP = { 409: t("order.err.ship409"), 422: t("order.err.ship422") };
  const ERR_ADVANCE = { 409: t("err.shipmentChanged"), 403: t("err.403") };
  const ERR_CANCEL = { 409: t("err.cancelBlocked") };
  const ERR_REFUND = { 409: t("refund.err.changed") };

  let typedNote = ""; // the refund note, kept when the page reads itself again
  const body = h("div", { class: "view" });
  root.append(body);

  async function load() {
    let order, payments = [], shipments = [], payErr = null, shipErr = null;
    try { order = await data.getOrder(id); } catch (e) {
      if (ctx.alive()) clear(body).append(h("a", { class: "backlink", href: "#/orders" }, t("order.back")), errorState(e, load));
      return;
    }
    const jobs = [];
    if (can("payment.view")) jobs.push(data.listOrderPayments(id).then((r) => { payments = r; }).catch((e) => { payErr = e; }));
    if (can("shipment.view")) jobs.push(data.listOrderShipments(id).then((r) => { shipments = r; }).catch((e) => { shipErr = e; }));
    await Promise.all(jobs);
    if (ctx.alive()) draw(order, payments, shipments, { payErr, shipErr });
  }

  function draw(o, payments, shipments, errs) {
    const a = o.shipping_address || {};
    const gifts = (o.items || []).filter((i) => (i.gift_message || "").trim());
    clear(body).append(
      h("a", { class: "backlink", href: "#/orders", "data-testid": "back-orders" }, t("order.back")),
      pageHeader(t("order.title", { id: o.id }), { eyebrow: format.dateTime(o.created_at) }),
      h("div", { class: "detail-chips", "data-testid": "detail-chips" }, orderChips(ctx, o)),

      // Gift message: large, first, impossible to miss.
      gifts.length
        ? card(h("div", { class: "card__head" }, h("h2", {}, t("order.gift.title"))),
          ...gifts.map((i) => h("blockquote", { class: "gift", "data-testid": "gift-message" },
            h("p", { class: "gift__text" }, i.gift_message),
            h("footer", { class: "gift__for" }, t("order.gift.for", { title: i.product_title, size: sizeOf(i.sku_code) ? `　${sizeOf(i.sku_code)}` : "", qty: i.quantity })))))
        : h("p", { class: "muted", "data-testid": "no-gift" }, t("order.gift.none")),

      card(h("div", { class: "card__head" }, h("h2", {}, t("order.delivery.title"))),
        h("div", { class: "kvs" },
          kv(t("order.delivery.date"), h("strong", { class: "bigdate", "data-testid": "delivery-date" }, deliveryLabel(ctx, o.requested_delivery_date))),
          kv(t("order.delivery.recipient"), a.recipient_name || "—", { "data-testid": "recipient" }),
          kv(t("order.delivery.phone"), a.phone ? h("a", { href: `tel:${a.phone}` }, a.phone) : "—"),
          kv(t("order.delivery.address"), shippingAddressText(a) || "—"),
          kv(t("order.delivery.method"), o.shipping_method_name || "—"))),

      card(h("div", { class: "card__head" }, h("h2", {}, t("order.items.title"))),
        h("div", { class: "lines", "data-testid": "items" }, (o.items || []).map((i) => h("div", { class: "line", "data-sku": i.sku_code },
          h("div", { class: "line__main" },
            h("strong", {}, i.product_title),
            h("span", { class: "muted" }, `${t("order.items.sku", { sku: i.sku_code })}${sizeOf(i.sku_code) ? t("order.items.size", { size: sizeOf(i.sku_code) }) : ""}`)),
          h("div", { class: "line__qty" }, `${format.money(i.price_amount)} × ${i.quantity}`, h("small", { "data-testid": "shipped-qty" }, t("order.items.shipped", { shipped: i.shipped_quantity || 0, qty: i.quantity }))),
          h("div", { class: "line__total" }, format.money(i.line_total)))))),

      card(h("div", { class: "card__head" }, h("h2", {}, t("order.amounts.title"))),
        h("div", { class: "kvs", "data-testid": "amounts" },
          kv(t("order.amounts.subtotal"), format.money(o.subtotal_amount), { "data-testid": "amt-subtotal" }),
          Number(o.discount_amount) > 0 ? kv(t("order.amounts.discount", { tier: o.member_tier_name ? t("order.amounts.discountTier", { name: o.member_tier_name }) : "" }), `－${format.money(o.discount_amount)}`, { "data-testid": "amt-discount" }) : "",
          kv(t("order.amounts.shipping"), format.money(o.shipping_fee), { "data-testid": "amt-shipping" }),
          kv(t("order.amounts.total"), h("strong", {}, format.money(o.total_amount)), { "data-testid": "amt-total" }))),

      paymentCard(o, payments, errs.payErr),
      shipmentsCard(o, shipments, errs.shipErr),
      timelineCard(o, payments, shipments),
      refundCard(o),
      cancelCard(o));
  }

  function paymentCard(o, payments, err) {
    const parts = [h("div", { class: "card__head" }, h("h2", {}, t("order.payment.title")), paymentChip(ctx, o))];
    if (!can("payment.view")) return card(...parts);
    if (err) parts.push(h("p", { class: "form-error" }, errorMessage(err)));
    else if (!payments.length) parts.push(h("p", { class: "muted" }, t("order.payment.none")));
    else parts.push(h("div", { class: "lines", "data-testid": "payments" }, payments.map((p) => h("div", { class: "line", "data-testid": "payment-row" },
      h("div", { class: "line__main" }, h("strong", {}, `${p.provider}　${paymentRecordLabel(ctx, p.status) ?? p.status}`), h("span", { class: "muted mono" }, p.provider_reference)),
      h("div", { class: "line__qty" }, format.dateTime(p.paid_at || p.created_at)),
      h("div", { class: "line__total" }, format.money(p.amount))))));
    parts.push(h("p", { class: "field__hint" }, t("order.payment.note")));
    return card(...parts);
  }

  function shipmentsCard(o, shipments, err) {
    const parts = [h("div", { class: "card__head" }, h("h2", {}, t("order.shipments.title")))];
    if (!can("shipment.view") && !can("shipment.create")) return card(...parts, h("p", { class: "muted" }, t("order.shipments.noView")));
    if (err) return card(...parts, h("p", { class: "form-error" }, errorMessage(err)));
    const byID = new Map((o.items || []).map((i) => [i.id, i]));
    if (!shipments.length) parts.push(h("p", { class: "muted", "data-testid": "no-shipments" }, t("order.shipments.none")));
    for (const s of shipments) parts.push(parcel(o, s, byID));

    if (can("shipment.create")) {
      const why = logic.shipBlocker(o, shipments);
      if (why) parts.push(h("p", { class: "notice", "data-testid": "ship-blocker" }, t(`shipBlocker.${why}`)));
      else {
        const outstanding = (o.items || []).filter((i) => logic.remainingQty(i) > 0);
        const pieces = outstanding.reduce((n, i) => n + logic.remainingQty(i), 0);
        parts.push(h("div", { class: "actions" },
          button(t("order.ship.all"), { kind: "primary", "data-testid": "ship-all", onClick: () => shipDialog(o, null) }),
          pieces > 1 ? button(t("order.ship.partial"), { "data-testid": "ship-partial", onClick: () => shipDialog(o, outstanding) }) : ""));
      }
    }
    return card(...parts);
  }

  function parcel(o, s, byID) {
    const acts = [];
    if (s.status === ctx.enums.SHIPMENT.SHIPPED && can("shipment.update")) {
      acts.push(button(t("order.parcel.markDelivered"), { kind: "primary", small: true, "data-testid": "mark-delivered", onClick: () => advance(o, s, "delivered") }));
      if (can("shipment.return")) acts.push(button(t("order.parcel.markReturned"), { kind: "danger-ghost", small: true, "data-testid": "mark-returned", onClick: () => advance(o, s, "returned") }));
    }
    return h("div", { class: "parcel", "data-testid": "parcel", "data-shipment-id": String(s.id) },
      h("div", { class: "parcel__head" }, h("strong", {}, t("order.parcel.title", { id: s.id })), badge(shipmentLabel(ctx, s.status) ?? s.status, s.status === 3 ? "bad" : "ok")),
      h("div", { class: "kvs" },
        kv(t("order.parcel.carrier"), s.carrier || "—"),
        kv(t("order.parcel.tracking"), s.tracking_number ? h("span", { class: "mono" }, s.tracking_number) : "—"),
        kv(t("order.parcel.shippedAt"), format.dateTime(s.shipped_at)),
        s.delivered_at ? kv(t("order.parcel.deliveredAt"), format.dateTime(s.delivered_at)) : ""),
      h("ul", { class: "parcel__items" }, (s.items || []).map((si) => {
        const it = byID.get(si.order_item_id);
        return h("li", {}, t("order.parcel.item", { title: it ? it.product_title : t("order.parcel.unknownItem", { id: si.order_item_id }), qty: si.quantity }));
      })),
      acts.length ? h("div", { class: "actions" }, acts) : "");
  }

  function shipDialog(o, partialItems) {
    const carrier = input({ value: o.shipping_method_name || "", maxlength: "100", "data-testid": "ship-carrier", autocomplete: "off", placeholder: t("order.ship.carrierPlaceholder") });
    const tracking = input({ maxlength: "100", "data-testid": "ship-tracking", autocomplete: "off", placeholder: t("order.ship.trackingPlaceholder") });
    const wCarrier = field(t("order.ship.carrier"), carrier, { pointer: "/carrier" });
    const wTrack = field(t("order.ship.tracking"), tracking);
    const rows = (partialItems || []).map((i) => {
      const qty = input({ value: String(logic.remainingQty(i)), inputmode: "numeric", "data-testid": "ship-qty", "data-item": String(i.id), "aria-label": t("order.ship.qtyAria", { title: i.product_title }) });
      return { i, qty, w: field(t("order.ship.qtyLabel", { title: i.product_title, n: logic.remainingQty(i) }), qty, { pointer: `/qty/${i.id}` }) };
    });
    const content = h("div", { class: "form" },
      partialItems ? h("p", { class: "dlg__msg" }, t("order.ship.partialHint"))
        : h("p", { class: "dlg__msg" }, t("order.ship.allHint")),
      wCarrier, wTrack, ...rows.map((r) => r.w));
    showDialog({
      title: partialItems ? t("order.ship.partial") : t("order.ship.all"),
      content,
      actions: [
        { label: t("common.cancel"), kind: "ghost" },
        { label: t("order.ship.confirm"), kind: "primary", testid: "ship-confirm", onClick: async () => {
          for (const w of [wCarrier, ...rows.map((r) => r.w)]) setFieldError(w, "");
          const quantities = partialItems ? Object.fromEntries(rows.map((r) => [r.i.id, r.qty.value])) : null;
          try {
            await actions.createShipment(o.id, { carrier: carrier.value, tracking: tracking.value, quantities });
            toast(t("order.ship.created"));
            await load();
          } catch (e) {
            if (e.fields) {
              const unplaced = applyFieldErrors(content, e.fields);
              for (const m of unplaced) toast(m, "error");
            } else toast(errorMessage(e, ERR_SHIP), "error");
            return false;
          }
        } },
      ],
    });
    carrier.focus();
  }

  async function advance(o, s, target) {
    const returned = target === "returned";
    try {
      const r = await actions.advanceShipment(o.id, s.id, target);
      if (r.cancelled) return;
      toast(returned ? t("order.parcel.returnedToast") : t("order.parcel.deliveredToast"));
      await load();
    } catch (e) { toast(errorMessage(e, ERR_ADVANCE), "error"); }
  }

  function timelineCard(o, payments, shipments) {
    return card(h("div", { class: "card__head" }, h("h2", {}, t("order.timeline.title"))),
      h("ol", { class: "timeline", "data-testid": "timeline" }, logic.timeline(o, payments, shipments).map((e) =>
        h("li", {}, h("span", { class: "timeline__at" }, format.dateTime(e.at)), h("span", {}, t(`order.timeline.${e.kind}`, { provider: e.provider ?? "", id: e.id ?? "", carrier: e.carrier ?? "" }))))));
  }

  // Who cancelled, why, and the manual refund (the platform never refunds by itself; the merchant refunds outside the system and then marks it here).
  function refundCard(o) {
    const state = o.refund_state ?? enums.REFUND.NONE;
    const cancelled = o.status === enums.ORDER_STATUS.CANCELLED;
    if (!cancelled && state === enums.REFUND.NONE) return "";
    const by = o.cancelled_by === "customer" || o.cancelled_by === "merchant" ? t(`refund.cancelledBy.${o.cancelled_by}`) : "";
    const code = o.cancel_reason_code ? (Object.values(enums.CANCEL_REASON).includes(o.cancel_reason_code) ? t(`cancelReason.${o.cancel_reason_code}`) : t("cancelReason.other")) : "";
    const reason = [code, o.cancel_reason || ""].filter(Boolean).join("：");
    const parts = [h("div", { class: "card__head" }, h("h2", {}, t(cancelled ? "refund.title" : "refund.titleOnly")),
      state === enums.REFUND.NEEDED ? badge(t("refund.badge.needed"), "warn") : state === enums.REFUND.HANDLED ? badge(t("refund.badge.handled"), "ok") : "")];
    parts.push(h("div", { class: "kvs", "data-testid": "refund-info" },
      cancelled && o.cancelled_at ? kv(t("refund.cancelledAt"), format.dateTime(o.cancelled_at)) : "",
      by ? kv(t("refund.cancelledBy"), by, { "data-testid": "cancelled-by" }) : "",
      cancelled ? kv(t("refund.cancelReason"), reason || t("refund.cancelReason.none"), { "data-testid": "cancel-reason" }) : "",
      kv(t("refund.state"), t(`refund.state.${state}`), { "data-testid": "refund-state" }),
      o.refund_needed_at ? kv(t("refund.neededAt"), format.dateTime(o.refund_needed_at)) : "",
      o.refund_handled_at ? kv(t("refund.handledAt"), format.dateTime(o.refund_handled_at)) : "",
      state === enums.REFUND.HANDLED ? kv(t("refund.note"), o.refund_note || "—", { "data-testid": "refund-note" }) : ""));
    if (state === enums.REFUND.NEEDED) {
      // Paid more than once: what is owed depends on whether the order goes on.
      const owed = o.duplicate_payment !== true ? "text" : cancelled ? "extraCancelled" : o.fulfillment_status === enums.FULFILLMENT.RETURNED ? "extraReturned" : "extra";
      parts.push(h("p", { class: "notice", "data-testid": "refund-pending-text" }, t(`refund.pending.${owed}`, { n: o.succeeded_payments, extra: o.succeeded_payments - 1 })));
      parts.push(can("order.refund") ? markHandledForm(o) : h("p", { class: "field__hint", "data-testid": "refund-owner-only" }, t("refund.pending.ownerOnly")));
    } else if (state === enums.REFUND.HANDLED) parts.push(h("p", { class: "field__hint" }, t("refund.handled.text")));
    return card(...parts);
  }

  // The core checks the permission and the note, then shows its own confirmation (with a fixed warning) before anything is sent.
  function markHandledForm(o) {
    const note = textarea({ rows: "2", maxlength: String(enums.REFUND_NOTE_MAX), "data-testid": "refund-note-input", autocomplete: "off" });
    note.value = typedNote;
    note.addEventListener("input", () => { typedNote = note.value; });
    const wNote = field(t("refund.mark.noteLabel"), note, { pointer: "/note", hint: t("refund.mark.noteHint", { max: enums.REFUND_NOTE_MAX }) });
    const submit = button(t("refund.mark.button"), { kind: "primary", type: "submit", "data-testid": "mark-refund-handled" });
    const form = h("form", { class: "form", novalidate: true, "data-testid": "refund-form", onsubmit: async (ev) => {
      ev.preventDefault();
      setFieldError(wNote, "");
      try {
        const r = await actions.markRefundHandled(o.id, { note: note.value, shown: o });
        if (r.cancelled) return;
        typedNote = "";
        toast(t("refund.mark.done"));
        await load();
      } catch (e) {
        if (e.fields) { for (const m of applyFieldErrors(form, e.fields)) toast(m, "error"); } else toast(errorMessage(e, ERR_REFUND), "error");
        if (e.kind === "state") await load(); // the order changed under us (handled elsewhere, another payment): show what it is now
      }
    } }, wNote, submit);
    return form;
  }

  function cancelCard(o) {
    if (!can("order.cancel") || o.status === enums.ORDER_STATUS.CANCELLED) return "";
    if (!logic.canCancelOrder(o)) {
      const why = o.cancel_blocked_reason;
      return h("p", { class: "field__hint", "data-testid": "cancel-note" }, why === "shipped" || why === "refunding" || why === "already_cancelled" ? t(`cancelBlocked.${why}`) : t("order.cancel.note"));
    }
    const paid = o.payment_status === enums.PAYMENT.PAID || o.payment_status === enums.PAYMENT.PARTIAL_REFUND;
    const code = select([{ value: "", label: t("order.cancel.reasonNone") }, ...Object.values(enums.CANCEL_REASON).map((c) => ({ value: c, label: t(`cancelReason.${c}`) }))], "",
      { "data-testid": "cancel-reason-code", "aria-label": t("order.cancel.reasonLabel") });
    const text = input({ maxlength: String(enums.CANCEL_REASON_MAX), autocomplete: "off", "data-testid": "cancel-reason-text" });
    const wCode = field(t("order.cancel.reasonLabel"), code, { pointer: "/reason_code" });
    const wText = field(t("order.cancel.reasonTextLabel"), text, { pointer: "/reason", hint: t("order.cancel.reasonTextHint", { max: enums.CANCEL_REASON_MAX }) });
    const form = h("div", { class: "form" }, wCode, wText);
    return card(h("div", { class: "card__head" }, h("h2", {}, t("order.cancel.title"))),
      h("p", { class: "muted" }, t("order.cancel.text")),
      paid ? h("p", { class: "notice", "data-testid": "cancel-paid-warning" }, t("order.cancel.paidWarn")) : "",
      form,
      h("div", { class: "actions" }, button(t("order.cancel.button"), { kind: "danger-ghost", "data-testid": "cancel-order", onClick: async () => {
        setFieldError(wCode, ""); setFieldError(wText, "");
        try {
          const r = await actions.cancelOrder(o.id, { reasonCode: code.value, reason: text.value });
          if (r.cancelled) return;
          toast(r.refundNeeded ? t("order.cancel.doneRefund") : t("order.cancel.done"));
          await load();
        } catch (e) {
          if (e.fields) { for (const m of applyFieldErrors(form, e.fields)) toast(m, "error"); } else toast(errorMessage(e, ERR_CANCEL), "error");
          if (e.kind === "state") await load();
        }
      } })));
  }

  body.append(loading());
  await load();
}
