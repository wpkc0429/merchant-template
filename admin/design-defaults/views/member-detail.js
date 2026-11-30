// Customer detail: points, tier, orders, and (for people who may) a manual point adjustment. Customers who only ever checked out as guests are labelled 訪客.
import { orderCard } from "../parts/order-parts.js";
import { formatPoints, identity } from "../parts/member-parts.js";

export default async function memberDetail(root, ctx) {
  const { h, clear, pageHeader, errorState, badge, card, button, input, field, toast, busy, clearFieldErrors, applyFieldErrors } = ctx.ui;
  const { t, can, data, actions, format, enums, errorMessage } = ctx;
  const id = Number(ctx.route.params.id);

  let m;
  try { m = await data.getMember(id); } catch (e) {
    root.append(h("a", { class: "backlink", href: "#/members" }, t("member.back")), errorState(e, () => ctx.reload()));
    return;
  }
  const stat = (label, value, sub, testid) => h("div", { class: "stat", "data-testid": testid }, h("div", { class: "stat__label" }, label), h("div", { class: "stat__value stat__value--sm" }, value), h("div", { class: "stat__sub" }, sub || ""));
  const stats = h("div", { class: "stats", "data-testid": "member-stats" });
  const ordersBox = h("div", { class: "ocards", "data-testid": "member-orders" });
  const pointsBox = h("div", { class: "lines", "data-testid": "member-points" });
  const pointsValue = h("div", { class: "stat__value stat__value--sm" }, formatPoints(ctx, m.points));
  const pointsStat = h("div", { class: "stat", "data-testid": "stat-points" }, h("div", { class: "stat__label" }, t("member.stat.points")), pointsValue, h("div", { class: "stat__sub" }, t("member.stat.pointsSub")));
  const tierStat = stat(t("member.stat.tier"), m.level?.name || t("member.stat.noTier"),
    m.level ? `${t("member.stat.threshold", { points: formatPoints(ctx, m.level.min_points) })}${m.level.discount_percent ? t("member.stat.discount", { pct: m.level.discount_percent }) : ""}` : "", "stat-tier");

  // Manual point adjustment. The core checks the permission, the limits and the balance, asks for the confirmation (with the fixed warning) and never sends a request twice.
  function adjustForm() {
    const delta = input({ name: "delta", inputmode: "numeric", autocomplete: "off", "data-testid": "adjust-delta" });
    const reason = input({ name: "reason", autocomplete: "off", "data-testid": "adjust-reason" });
    const wDelta = field(t("member.points.adjust.delta"), delta, { pointer: "/points_delta", hint: t("member.points.adjust.deltaHint", { max: format.number(enums.ADJUST_MAX) }) });
    const wReason = field(t("member.points.adjust.reason"), reason, { pointer: "/reason", hint: t("member.points.adjust.reasonHint", { reasonMax: enums.REASON_MAX }) });
    const quick = h("div", { class: "form__row" }, [1, 2, 3].map((n) => button(t(`member.points.adjust.quick.${n}`), { "data-testid": `adjust-quick-${n}`, onClick: () => { reason.value = t(`member.points.adjust.quick.${n}`); reason.focus(); } })));
    const status = h("p", { class: "field__hint", role: "status", "data-testid": "adjust-status" });
    const submit = button(t("member.points.adjust.submit"), { kind: "primary", type: "submit", "data-testid": "adjust-submit" });
    const form = h("form", { class: "form", novalidate: true, "data-testid": "adjust-form", onsubmit: async (ev) => {
      ev.preventDefault();
      clearFieldErrors(form); status.textContent = "";
      const text = delta.value.trim();
      const n = /^[+-]?[0-9]+$/.test(text) ? Number(text) : NaN; // the core validates again (whole number, not zero, within the limit, not below zero in total)
      await busy(submit, async () => {
        try {
          const r = await actions.adjustMemberPoints(id, { delta: n, reason: reason.value });
          if (!ctx.alive() || r.cancelled) return;
          delta.value = ""; reason.value = "";
          status.textContent = t(r.recovered ? "member.points.adjust.recovered" : "member.points.adjust.done", { points: format.number(r.points) });
          toast(status.textContent);
          clear(pointsValue).append(formatPoints(ctx, r.points));
          await loadPoints();
        } catch (e) {
          if (!ctx.alive()) return;
          if (e.fields) { applyFieldErrors(form, e.fields); status.textContent = ""; } else toast(errorMessage(e), "error");
          if (e.reason === "unknown_outcome") await loadPoints();
        }
      });
    } }, wDelta, wReason, quick, h("p", { class: "field__hint" }, t("member.points.adjust.hint")), submit, status);
    return form;
  }

  async function loadPoints() {
    if (!can("point.view")) return;
    try {
      const r = await data.listPointTransactions(id);
      clear(pointsBox);
      if (!r.items.length) pointsBox.append(h("p", { class: "muted" }, t("member.points.none")));
      for (const tx of r.items) {
        const note = tx.reason || (tx.order_id ? t("member.points.order", { id: tx.order_id }) : "");
        pointsBox.append(h("div", { class: "line", "data-testid": "point-row" },
          h("div", { class: "line__main" }, h("strong", {}, [0, 1, 2].includes(tx.kind) ? t(`member.points.kind.${tx.kind}`) : t("member.points.kindOther")), h("span", { class: "muted" }, note),
            tx.actor ? h("span", { class: "muted", "data-testid": "point-actor" }, t("member.points.adjust.by", { name: tx.actor })) : ""),
          h("div", { class: "line__qty" }, format.dateTime(tx.created_at)),
          h("div", { class: "line__total" }, t("points.format", { n: `${tx.points_delta > 0 ? "+" : ""}${format.number(tx.points_delta)}` }))));
      }
    } catch (e) { clear(pointsBox).append(h("p", { class: "form-error" }, errorMessage(e))); }
  }

  root.append(
    h("a", { class: "backlink", href: "#/members" }, t("member.back")),
    pageHeader(m.email || t("members.fallbackName", { id: m.id }), { eyebrow: `MEMBER #${m.id}` }),
    h("div", { class: "detail-chips" }, identity(ctx, m), m.status === 1 ? badge(t("status.enabled"), "ok") : badge(t("status.disabled"), "bad")),
    stats,
    card(h("div", { class: "card__head" }, h("h2", {}, t("member.orders.title"))), ordersBox),
    can("point.adjust") ? card(h("div", { class: "card__head" }, h("h2", {}, t("member.points.adjust.title"))), adjustForm()) : "",
    can("point.view") ? card(h("div", { class: "card__head" }, h("h2", {}, t("member.points.title"))), pointsBox) : "");
  stats.append(pointsStat, tierStat);

  const jobs = [];
  if (can("order.view")) {
    jobs.push(data.memberOrderSummary(id).then((s) => {
      stats.append(stat(t("member.stat.orders"), format.number(s.orderCount), t("member.stat.ordersSub", { n: format.number(s.paidCount) }), "stat-orders"),
        stat(t("member.stat.spend"), format.money(s.spend), s.complete ? t("member.stat.spendSub") : t("member.stat.spendCapped"), "stat-spend"));
      clear(ordersBox);
      if (!s.recent.length) ordersBox.append(h("p", { class: "muted" }, t("member.orders.none")));
      else ordersBox.append(...s.recent.map((o) => orderCard(ctx, o)));
    }).catch((e) => { clear(ordersBox).append(h("p", { class: "form-error" }, errorMessage(e))); }));
  } else clear(ordersBox).append(h("p", { class: "muted" }, t("member.orders.noPerm")));
  jobs.push(loadPoints());
  await Promise.allSettled(jobs);
}
