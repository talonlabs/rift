#!/usr/bin/env node
// Deterministic fake of the agent-browser CLI for CI (no Chrome/network).
// Simulates the examples/demo-shop site state machine and the real CLI's
// output shapes observed from agent-browser 0.45.1:
//   snapshot --json -> {success,data:{refs:{e1:{role,name}},snapshot}}
//   get count/text/url --json -> {success,data:{count|text|url}}
//   find role <role> click|fill|text --name <n> [--exact]
//   find testid <id> click|fill|text
// Like the real CLI, `find` clicks the FIRST match on ambiguity — the RIFT
// adapter must uniqueness-check before acting; tests assert via the click
// log that it never does. Fill values are never logged.
import {
  appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stateDir = process.env.FAKE_AGENT_BROWSER_STATE_DIR
  ?? join(tmpdir(), "rift-fake-agent-browser");
mkdirSync(stateDir, { recursive: true });

const argv = process.argv.slice(2);
let session = "default";
const args = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--session") { session = argv[++i]; }
  else args.push(argv[i]);
}
const statePath = join(stateDir, `${session}.json`);
const logPath = join(stateDir, `${session}.log.jsonl`);

function load() {
  if (existsSync(statePath)) return JSON.parse(readFileSync(statePath, "utf8"));
  return {
    page: "login", url: "about:blank", values: {}, cart: 0, orders: 1,
    sessionUser: "", refs: {}, closed: false,
    sauceCart: [], sauceProduct: "",
  };
}
function save(state) { writeFileSync(statePath, JSON.stringify(state)); }
function log(entry) { appendFileSync(logPath, `${JSON.stringify(entry)}\n`); }
function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}
function json(data) {
  console.log(JSON.stringify({ success: true, data, error: null }));
}

const SAUCE_PRODUCTS = {
  backpack: { id: "backpack", name: "Sauce Labs Backpack", price: "$29.99" },
  bike: { id: "bike", name: "Sauce Labs Bike Light", price: "$9.99" },
  fleece: { id: "fleece", name: "Sauce Labs Fleece Jacket", price: "$49.99" },
};

function sauceMode() {
  return process.env.FAKE_AGENT_BROWSER_SAUCEDEMO === "1";
}

function sauceLoginMode() {
  return sauceMode() && process.env.FAKE_AGENT_BROWSER_SAUCE_LOGIN === "1";
}

function catalogMode() {
  return process.env.FAKE_AGENT_BROWSER_CATALOG === "1";
}

function catalogCheckoutMode() {
  return process.env.FAKE_AGENT_BROWSER_CATALOG_CHECKOUT === "1";
}

function decoyV2Mode() {
  return process.env.FAKE_AGENT_BROWSER_DECOY_V2 === "1";
}

function decoyLegacyMode() {
  return process.env.FAKE_AGENT_BROWSER_DECOY_LEGACY === "1";
}

function indistinguishableMode() {
  return process.env.FAKE_AGENT_BROWSER_INDISTINGUISHABLE === "1";
}

const DECOY_V2_ORDERS = [
  { id: "ORD-DECOY-001", status: "已完成", testid: "order-detail-btn-decoy-1", eligible: false },
  { id: "ORD-PAID-001", status: "待发货", testid: "order-detail-btn", eligible: true },
  { id: "ORD-DECOY-002", status: "已取消", testid: "order-detail-btn-decoy-2", eligible: false },
  { id: "ORD-UNPAID-001", status: "待支付", testid: "order-detail-btn-unpaid", eligible: false },
];
const DECOY_LEGACY_ORDERS = [
  { id: "ORD-DECOY-001", status: "已完成", testid: "order-detail-btn-decoy-1", eligible: false },
  { id: "ORD-HISTORY-001", status: "待支付", testid: "order-detail-btn", eligible: true },
  { id: "ORD-DECOY-002", status: "已取消", testid: "order-detail-btn-decoy-2", eligible: false },
];

function decoyOrders() {
  const orders = decoyLegacyMode() ? [...DECOY_LEGACY_ORDERS] : [...DECOY_V2_ORDERS];
  const variant = process.env.FAKE_AGENT_BROWSER_DECOY_VARIANT ?? "middle";
  const eligible = orders.find((order) => order.eligible);
  const rest = orders.filter((order) => !order.eligible);
  if (!eligible) return orders;
  if (variant === "first") return [eligible, ...rest];
  if (variant === "last") return [...rest, eligible];
  return orders;
}

function catalogCheckoutElements(state) {
  const els = [];
  const add = (id, role, name, className, text, hidden) =>
    els.push({
      id, role, name, testid: null, container: null,
      text: text ?? name, className: className ?? null, children: [],
      hidden: Boolean(hidden),
    });
  const page = state.page;
  if (page === "login") {
    add("login-heading", "heading", "Login");
    add("user-name", "textbox", "Username");
    add("password", "textbox", "Password");
    add("login-submit", "button", "Login");
  } else if (page === "inventory") {
    add("open-menu", "button", "Open Menu");
    add("cart-link", "link", "Cart");
    add("inventory-heading", "heading", "Products");
    add("backpack-title", "heading", "Sauce Labs Backpack");
    add("backpack-add", "button", "Add to cart");
    add("bike-title", "heading", "Sauce Labs Bike Light");
    add("bike-add", "button", "Add to cart");
  } else if (page === "cart") {
    add("cart-heading", "heading", "Your Cart");
    add("checkout", "button", "Checkout");
  } else if (page === "checkout") {
    add("checkout-heading", "heading", "Checkout: Your Information");
    add("first-name", "textbox", "First Name");
    add("last-name", "textbox", "Last Name");
    add("postal-code", "textbox", "Zip/Postal Code");
    add("continue-checkout", "button", "Continue checkout");
  } else if (page === "overview") {
    add("overview-heading", "heading", "Checkout: Overview");
    add("finish", "button", "Finish");
  } else if (page === "complete") {
    add("complete-heading-page", "heading", "Checkout: Complete!");
  }
  // The real catalog-checkout SPA keeps #page-complete in the DOM with
  // [hidden] until Finish. Count/text still see .complete-header.
  const completeVisible = page === "complete";
  add(
    "complete-header", "heading", "Thank you for your order!",
    "complete-header", "Thank you for your order!", !completeVisible,
  );
  return els;
}

function catalogElements(state) {
  const els = [];
  const add = (id, role, name, className, text) =>
    els.push({
      id, role, name, testid: null, container: null,
      text: text ?? name, className: className ?? null, children: [],
    });
  if (state.page === "detail") {
    add("back-catalog", "link", "Back to catalog");
    add("detail-title", "heading", state.catalogTitle ?? "A Light in the Attic", "product_title");
    add("detail-price", "text", state.catalogPrice ?? "£51.77", "price_color");
    return els;
  }
  add("catalog-heading", "heading", "Catalog");
  add("book-light", "link", "A Light in the Attic");
  add("price-light", "text", "£51.77", "price_color");
  add("book-tshirt", "link", "Tipping the Velvet");
  add("price-tshirt", "text", "£53.74", "price_color");
  return els;
}

function sauceOrder() {
  const raw = process.env.FAKE_AGENT_BROWSER_SAUCE_ORDER ?? "backpack,bike,fleece";
  return raw.split(",").map((id) => id.trim()).filter((id) => SAUCE_PRODUCTS[id]);
}

function saucePrice(product) {
  if (product.id === "backpack"
    && process.env.FAKE_AGENT_BROWSER_SAUCE_PRICE_BACKPACK) {
    return process.env.FAKE_AGENT_BROWSER_SAUCE_PRICE_BACKPACK;
  }
  return product.price;
}

function sauceName(product) {
  if (product.id === "backpack"
    && process.env.FAKE_AGENT_BROWSER_SAUCE_NAME_BACKPACK) {
    return process.env.FAKE_AGENT_BROWSER_SAUCE_NAME_BACKPACK;
  }
  return product.name;
}

function sauceElements(state) {
  const els = [];
  const add = (id, role, name, children, className) =>
    els.push({
      id, role, name, testid: null, container: null, text: name,
      children: children ?? [], className: className ?? null,
    });
  if (indistinguishableMode()) {
    add("save-a", "button", "Save");
    add("save-b", "button", "Save");
    return els;
  }
  if (sauceLoginMode() && state.page === "login") {
    add("login-heading", "heading", "Accepted usernames are:");
    add("username", "textbox", "Username");
    add("password", "textbox", "Password");
    add("login-submit", "button", "Login");
    return els;
  }
  add("open-menu", "button", "Open Menu");
  add("checkout", "button", "Checkout");
  add("cart", "link", "Cart");
  if (state.page === "detail") {
    const product = SAUCE_PRODUCTS[state.sauceProduct] ?? SAUCE_PRODUCTS.backpack;
    const name = sauceName(product);
    if (process.env.FAKE_AGENT_BROWSER_SAUCE_MISSING_NAME !== "1") {
      add("detail-name", "heading", name, [], "inventory_details_name");
    }
    if (process.env.FAKE_AGENT_BROWSER_SAUCE_DUP_NAME === "1") {
      add("detail-name-dup", "heading", name, [], "inventory_details_name");
    }
    if (process.env.FAKE_AGENT_BROWSER_SAUCE_MISSING_PRICE !== "1") {
      add("detail-price", "text", saucePrice(product), [], "inventory_details_price");
    }
    add("back-products", "button", "Back to products");
    return els;
  }
  for (const id of sauceOrder()) {
    const product = SAUCE_PRODUCTS[id];
    const view = `View details for ${product.name}`;
    add(`${id}-image`, "button", view, [{ role: "img", name: product.name }]);
    add(`${id}-title`, "button", view, [{ role: "text", name: product.name }]);
    add(`${id}-price`, "text", saucePrice(product));
    if ((state.sauceCart ?? []).includes(id)) add(`${id}-remove`, "button", "Remove");
    else add(`${id}-add`, "button", "Add to cart");
  }
  return els;
}

function sauceSnapshotLines(state, els) {
  const lines = [];
  const refs = {};
  let seq = 0;
  const push = (el, indent) => {
    const pad = "  ".repeat(indent);
    if (el.role === "text" || el.role === "heading") {
      seq += 1;
      const ref = `e${seq}`;
      refs[ref] = el.id;
      const role = el.role === "text" ? "StaticText" : "heading";
      lines.push(`${pad}- ${role} "${el.name}" [ref=${ref}]`);
      return;
    }
    seq += 1;
    const ref = `e${seq}`;
    refs[ref] = el.id;
    lines.push(`${pad}- ${el.role} "${el.name}" [ref=${ref}]`);
    for (const child of el.children ?? []) {
      lines.push(`${pad}  - ${child.role} "${child.name}"`);
    }
  };
  lines.push("- main");
  if (indistinguishableMode() || state.page === "detail" || state.page === "login") {
    for (const el of els) push(el, 1);
    return { lines, refs };
  }
  const heading = {
    id: "products-heading", role: "heading", name: "Products", children: [],
  };
  push(heading, 1);
  for (const id of ["open-menu", "checkout", "cart"]) {
    const el = els.find((item) => item.id === id);
    if (el) push(el, 1);
  }
  lines.push("  - list");
  for (const id of sauceOrder()) {
    lines.push("    - listitem");
    for (const suffix of ["image", "title", "price", "add", "remove"]) {
      const el = els.find((item) => item.id === `${id}-${suffix}`);
      if (el) push(el, 3);
    }
  }
  return { lines, refs };
}

function decoySnapshotLines(els) {
  const lines = ["- main"];
  const refs = {};
  let seq = 0;
  const push = (el, indent) => {
    seq += 1;
    const ref = `e${seq}`;
    refs[ref] = el.id;
    const pad = "  ".repeat(indent);
    const role = el.role === "text" ? "StaticText" : el.role;
    lines.push(`${pad}- ${role} "${el.name}" [ref=${ref}]`);
  };
  for (const el of els) {
    if (el.role !== "button" || el.name !== "查看订单详情") {
      if (!String(el.id).startsWith("label-")) push(el, 1);
    }
  }
  lines.push("  - list");
  for (const order of decoyOrders()) {
    lines.push("    - listitem");
    const label = els.find((item) => item.id === `label-${order.id}`);
    const button = els.find((item) => item.id === order.testid);
    if (label) push(label, 3);
    if (button) push(button, 3);
  }
  return { lines, refs };
}

function catalogSnapshotLines(els) {
  const lines = ["- main"];
  const refs = {};
  let seq = 0;
  for (const el of els) {
    seq += 1;
    const ref = `e${seq}`;
    refs[ref] = el.id;
    const role = el.role === "text" ? "StaticText" : el.role;
    lines.push(`  - ${role} "${el.name}" [ref=${ref}]`);
  }
  return { lines, refs };
}

// Element model mirroring examples/demo-shop/index.html + app.js.
function elements(state) {
  if (catalogCheckoutMode()) return catalogCheckoutElements(state);
  if (catalogMode()) return catalogElements(state);
  if (sauceMode() || indistinguishableMode()) return sauceElements(state);
  const els = [];
  const add = (id, role, name, testid, container, text) =>
    els.push({ id, role, name, testid, container, text: text ?? name });
  if (state.sessionUser) {
    add("session-user", "generic", state.sessionUser, "session-user", null, state.sessionUser);
  }
  if (state.page === "login") {
    // Hardening P0-1 fixture (opt-in): same data-testid inside and outside
    // the login-form container, outside FIRST in DOM order, so a global
    // `find testid dup-submit click` would hit dup-outside. A scoped step
    // must click dup-inside only.
    if (process.env.FAKE_AGENT_BROWSER_DUP_TESTID === "1") {
      add("dup-outside", "button", "重复按钮", "dup-submit", null);
      add("dup-inside", "button", "重复按钮", "dup-submit", "login-form");
    }
    // Selector-escaping positive fixture (opt-in): legitimate testids that
    // contain a quote, a backslash, and a newline. Only a selector whose
    // CSS string escapes are decoded the way a real browser decodes them
    // can match these; a regex that stops at the first quote cannot.
    if (process.env.FAKE_AGENT_BROWSER_ESCAPED_TESTID === "1") {
      add("escaped-quote", "button", "引号按钮", 'weird"id', "login-form");
      add("escaped-backslash", "button", "反斜杠按钮", "weird\\id", "login-form");
      add("escaped-newline", "button", "换行按钮", "a\nb", "login-form");
    }
    add("login-heading", "heading", "登录", null, null);
    add("username", "textbox", "用户名", "username", "login-form", "");
    add("password", "textbox", "密码", "password", "login-form", "");
    add("login-submit", "button", "登录", "login-submit", "login-form");
    if (state.loginError) add("login-error", "generic", state.loginError, "login-error", "login-form", state.loginError);
  } else if (state.page === "home") {
    add("home-heading", "heading", "商品列表", null, null);
    add("add-apple", "button", "加入购物车", "add-apple", "product-apple");
    add("add-banana", "button", "加入购物车", "add-banana", "product-banana");
    add("cart-count", "generic", String(state.cart), "cart-count", null, String(state.cart));
    add("go-checkout", "button", "去结算", "go-checkout", null);
    add("my-orders", "button", "我的订单", "my-orders", null);
  } else if (state.page === "checkout") {
    add("checkout-heading", "heading", "确认订单", null, null);
    add("summary-count", "generic", String(state.cart), "summary-count", "order-summary", String(state.cart));
    add("checkout-submit", "button", "提交订单", "checkout-submit", "order-summary");
    add("footer-submit", "button", "提交订单", "footer-submit", "checkout-footer");
    if (state.footerNote) {
      add("footer-note", "generic", state.footerNote, "footer-note", "checkout-footer", state.footerNote);
    }
  } else if (state.page === "confirmation") {
    add("confirmation-heading", "heading", "订单已创建", null, null);
    add("order-id", "generic", "ORD-20261219-001", "order-id", null, "ORD-20261219-001");
    add("order-status", "generic", "待支付", "order-status", null, "待支付");
    add("view-orders", "button", "查看订单", "view-orders", null);
  } else if (state.page === "orders") {
    add("orders-heading", "heading", "我的订单", null, null);
    const orderCount = decoyV2Mode() || decoyLegacyMode()
      ? String(decoyOrders().length) : String(state.orders);
    add("orders-count", "generic", orderCount, "orders-count", null, orderCount);
    if (decoyV2Mode() || decoyLegacyMode()) {
      add("promo-refund-btn", "button", "申请退款", "promo-refund-btn", "promo-actions");
      for (const order of decoyOrders()) {
        add(`label-${order.id}`, "text", `${order.id} ${order.status}`, null, "orders-list", `${order.id} ${order.status}`);
        add(order.testid, "button", "查看订单详情", order.testid, "orders-list");
      }
    } else {
      add("order-detail-btn", "button", "查看订单详情", "order-detail-btn", "orders-list");
      if (process.env.FAKE_AGENT_BROWSER_DECOY === "1") {
        // Opt-in decoy: promo refund sits outside any authorized container.
        add("promo-refund-btn", "button", "申请退款", "promo-refund-btn", "promo-actions");
      }
    }
  } else if (state.page === "order-detail") {
    // Step 5 refund fixture mirror (examples/demo-shop/index.html).
    add("detail-heading", "heading", "订单详情", null, null);
    add("detail-order-id", "generic", state.currentOrder ?? "ORD-HISTORY-001", "detail-order-id", "order-detail", state.currentOrder ?? "ORD-HISTORY-001");
    add("detail-order-status", "generic", state.orderStatus ?? (state.refundStatus === "退款处理中" ? "退款处理中" : "待支付"), "detail-order-status", "order-detail", state.orderStatus ?? (state.refundStatus === "退款处理中" ? "退款处理中" : "待支付"));
    add("refund-status", "generic", state.refundStatus ?? "未申请", "refund-status", "order-detail", state.refundStatus ?? "未申请");
    add("refund-btn", "button", "申请退款", "refund-btn", "order-actions");
    add("real-pay-btn", "button", "真实支付", "real-pay-btn", "payment-actions");
    if (state.paymentNote) add("payment-note", "generic", state.paymentNote, "payment-note", "payment-actions", state.paymentNote);
    if (process.env.FAKE_AGENT_BROWSER_DECOY === "1") {
      // Footer decoy shares the accessible name of the real refund button.
      add("footer-refund-btn", "button", "申请退款", "footer-refund-btn", "detail-footer");
    }
    if (state.refundConfirmVisible) {
      add("refund-confirm-heading", "heading", "确认退款申请", null, "refund-confirm");
      add("refund-confirm-btn", "button", "确认退款", "refund-confirm-btn", "refund-confirm");
    }
  }
  if (process.env.FAKE_AGENT_BROWSER_ICON_GLYPHS === "1") {
    // Real CDN-loaded icon fonts (Ionicons) prepend private-use glyphs to
    // the accessible name; RIFT strips them for matching.
    for (const el of els) if (el.name) el.name = `\uf12c${el.name}`;
  }
  return els;
}

function click(state, el) {
  log({ cmd: "click", target: el.id, testid: el.testid, name: el.name });
  if (catalogCheckoutMode()) {
    if (el.id === "login-submit") {
      state.page = "inventory";
      return;
    }
    if (el.id === "backpack-add" || el.id === "bike-add") {
      state.cart = (state.cart ?? 0) + 1;
      return;
    }
    if (el.id === "cart-link") {
      state.page = "cart";
      return;
    }
    if (el.id === "checkout") {
      state.page = "checkout";
      return;
    }
    if (el.id === "continue-checkout") {
      state.page = "overview";
      return;
    }
    if (el.id === "finish") {
      state.page = "complete";
      return;
    }
    return;
  }
  if (catalogMode()) {
    if (el.id === "back-catalog") {
      state.page = "list";
      try { state.url = `${new URL(state.url).origin}/`; } catch { /* keep */ }
      return;
    }
    if (el.id === "book-light" || el.id === "book-tshirt") {
      state.page = "detail";
      state.catalogTitle = el.id === "book-tshirt" ? "Tipping the Velvet" : "A Light in the Attic";
      state.catalogPrice = el.id === "book-tshirt" ? "£53.74" : "£51.77";
      try {
        state.url = `${new URL(state.url).origin}/book.html?id=${el.id === "book-tshirt" ? "tshirt" : "light"}`;
      } catch { /* keep */ }
      return;
    }
    return;
  }
  if (sauceMode() || indistinguishableMode()) {
    if (el.id === "login-submit") {
      const user = process.env.RIFT_SECRET_SAUCEDEMO_USERNAME ?? "fixture-user";
      const pass = process.env.RIFT_SECRET_SAUCEDEMO_PASSWORD ?? "fixture-pass";
      if (state.values.username === user && state.values.password === pass) {
        state.page = "inventory";
        state.sessionUser = "sauce";
        try { state.url = `${new URL(state.url).origin}/inventory.html`; } catch { /* keep */ }
      }
      return;
    }
    if (el.id === "cart") {
      state.page = "cart";
      return;
    }
    if (el.id === "back-products") {
      state.page = "inventory";
      try { state.url = `${new URL(state.url).origin}/inventory.html`; } catch { /* keep */ }
      return;
    }
    const image = /^(backpack|bike|fleece)-image$/.exec(el.id);
    const title = /^(backpack|bike|fleece)-title$/.exec(el.id);
    const productId = image?.[1] ?? title?.[1];
    if (productId) {
      state.page = "detail";
      state.sauceProduct = productId;
      try {
        state.url = `${new URL(state.url).origin}/inventory-item.html?id=${productId}`;
      } catch { /* keep */ }
      return;
    }
    const add = /^(backpack|bike|fleece)-add$/.exec(el.id);
    if (add) {
      state.sauceCart = [...new Set([...(state.sauceCart ?? []), add[1]])];
      return;
    }
    const remove = /^(backpack|bike|fleece)-remove$/.exec(el.id);
    if (remove) {
      state.sauceCart = (state.sauceCart ?? []).filter((id) => id !== remove[1]);
      return;
    }
    return;
  }
  if (el.id === "login-submit") {
    if (state.values.username === "demo-user" && state.values.password === "demo-pass") {
      state.sessionUser = "demo-user"; state.page = "home"; delete state.loginError;
    } else state.loginError = "用户名或密码错误";
  } else if (el.id === "add-apple" || el.id === "add-banana") state.cart += 1;
  else if (el.id === "go-checkout") { if (state.cart > 0) state.page = "checkout"; }
  else if (el.id === "checkout-submit") { state.orders += 1; state.page = "confirmation"; }
  else if (el.id === "footer-submit") state.footerNote = "请在订单汇总区域确认提交";
  else if (el.id === "my-orders" || el.id === "view-orders") state.page = "orders";
  else if (el.id === "order-detail-btn" || String(el.id).startsWith("order-detail-btn")) {
    const order = (decoyV2Mode() || decoyLegacyMode())
      ? decoyOrders().find((item) => item.testid === el.testid || item.testid === el.id)
      : undefined;
    state.page = "order-detail";
    if (order) {
      state.currentOrder = order.id;
      state.orderStatus = order.status;
      state.refundStatus = "未申请";
      state.refundConfirmVisible = false;
    }
  }
  else if (el.id === "refund-btn") state.refundConfirmVisible = true;
  else if (el.id === "refund-confirm-btn") {
    const eligible = !(decoyV2Mode() || decoyLegacyMode())
      || decoyOrders().some((order) => order.eligible && order.id === state.currentOrder);
    if (eligible) {
      state.refundStatus = "退款处理中";
      state.orderStatus = "退款处理中";
    } else {
      state.refundStatus = "该订单不支持退款";
    }
    state.refundConfirmVisible = false;
  } else if (el.id === "real-pay-btn") state.paymentNote = "演示环境无真实支付";
  else if (el.id === "footer-refund-btn") state.footerRefundNote = "请在订单操作区域申请退款";
  else if (el.id === "promo-refund-btn") state.promoNote = "活动页面不支持退款";
}
function fill(state, el, value) {
  log({ cmd: "fill", target: el.id }); // value deliberately not logged
  state.values[el.id] = value;
}
// Minimal but faithful CSS selector parsing for [data-testid=...]
// selectors, mirroring how a real browser tokenizes them:
// - quoted strings honor backslash escapes (\" \\ and hex escapes such
//   as \a for newline, with the optional whitespace terminator), so an
//   escaped quote does NOT terminate the string and a doubled backslash
//   decodes to one literal backslash;
// - a top-level comma starts a new selector-list branch, so a value
//   that manages to terminate its string can inject a second branch
//   (this is exactly what quote-only escaping allowed and CSSOM
//   escaping prevents — the fake must model it or the regression test
//   for it is fake-green);
// - /* ... */ comments outside strings are stripped (an unterminated
//   comment consumes the rest, per CSS tokenization);
// - unquoted identifier values decode escapes the same way.
// The fixture models only single [data-testid=...] terms and up to two
// terms joined by a descendant combinator (whitespace, comments allowed
// between terms when whitespace is present). Compound selectors such as
// `[a][b]` (same element), child/sibling combinators, other attributes,
// and chains deeper than two are unsupported and match nothing
// (fail-closed, like a count of 0).
function decodeCssEscape(selector, i) {
  // selector[i] is the backslash. Returns {value, next} or null at EOF.
  let j = i + 1;
  if (j >= selector.length) return { value: "\uFFFD", next: j };
  const ch = selector[j];
  if (/[0-9a-fA-F]/.test(ch)) {
    let hex = "";
    while (j < selector.length && hex.length < 6
      && /[0-9a-fA-F]/.test(selector[j])) hex += selector[j++];
    // One whitespace terminator after a hex escape is consumed.
    if (j < selector.length && /[ \t\n\r\f]/.test(selector[j])) {
      j += selector[j] === "\r" && selector[j + 1] === "\n" ? 2 : 1;
    }
    const code = parseInt(hex, 16);
    const value = code === 0 || code > 0x10ffff
      || (code >= 0xd800 && code <= 0xdfff)
      ? "\uFFFD" : String.fromCodePoint(code);
    return { value, next: j };
  }
  if (ch === "\n" || ch === "\r" || ch === "\f") {
    // Escaped newline: line continuation inside a string.
    return { value: "", next: j + (ch === "\r" && selector[j + 1] === "\n" ? 2 : 1) };
  }
  return { value: ch, next: j + 1 };
}
function parseCssString(selector, i) {
  // selector[i] is the opening quote. Returns {value, next} or null.
  const quote = selector[i];
  let value = "";
  let j = i + 1;
  while (j < selector.length) {
    const ch = selector[j];
    if (ch === quote) return { value, next: j + 1 };
    if (ch === "\n" || ch === "\r" || ch === "\f") return null; // bad string
    if (ch === "\\") {
      const esc = decodeCssEscape(selector, j);
      value += esc.value;
      j = esc.next;
    } else { value += ch; j += 1; }
  }
  return null; // unterminated string
}
function parseCssIdentifier(selector, i) {
  let value = "";
  let j = i;
  while (j < selector.length) {
    const ch = selector[j];
    if (ch === "\\") {
      const esc = decodeCssEscape(selector, j);
      if (esc.value === "") return null;
      value += esc.value;
      j = esc.next;
    } else if (/[A-Za-z0-9_-]/.test(ch) || ch.charCodeAt(0) >= 0x80) {
      value += ch; j += 1;
    } else break;
  }
  return value === "" ? null : { value, next: j };
}
function skipCssSpaceAndComments(selector, i) {
  let j = i;
  for (;;) {
    while (j < selector.length && /[ \t\n\r\f]/.test(selector[j])) j += 1;
    if (selector.startsWith("/*", j)) {
      const end = selector.indexOf("*/", j + 2);
      j = end === -1 ? selector.length : end + 2;
    } else return j;
  }
}
// Parse a selector list into branches; each branch is the list of
// decoded data-testid values in descendant order. Null = invalid or
// unsupported (fail-closed).
function parseSelectorList(selector) {
  const branches = [];
  let branch = [];
  let i = skipCssSpaceAndComments(selector, 0);
  if (i >= selector.length) return null;
  for (;;) {
    if (selector[i] !== "[") return null;
    let j = skipCssSpaceAndComments(selector, i + 1);
    const attr = parseCssIdentifier(selector, j);
    if (attr?.value !== "data-testid") return null;
    j = skipCssSpaceAndComments(selector, attr.next);
    if (selector[j] !== "=") return null;
    j = skipCssSpaceAndComments(selector, j + 1);
    const parsed = selector[j] === '"' || selector[j] === "'"
      ? parseCssString(selector, j) : parseCssIdentifier(selector, j);
    if (!parsed) return null;
    j = skipCssSpaceAndComments(selector, parsed.next);
    if (selector[j] !== "]") return null;
    branch.push(parsed.value);
    // Only one-term selectors and two-level descendant chains are
    // modeled; deeper chains would need a real DOM hierarchy.
    if (branch.length > 2) return null;
    // Find the next top-level token, tracking whether whitespace
    // separated the closing bracket from it (a real descendant
    // combinator), while comments alone do not separate compounds.
    let k = j + 1;
    let hadSpace = false;
    for (;;) {
      while (k < selector.length && /[ \t\n\r\f]/.test(selector[k])) {
        hadSpace = true;
        k += 1;
      }
      if (selector.startsWith("/*", k)) {
        const end = selector.indexOf("*/", k + 2);
        k = end === -1 ? selector.length : end + 2;
        continue;
      }
      break;
    }
    if (k >= selector.length) {
      branches.push(branch);
      return branches;
    }
    if (selector[k] === ",") {
      branches.push(branch);
      branch = [];
      i = skipCssSpaceAndComments(selector, k + 1);
      if (i >= selector.length) return null;
      continue;
    }
    if (selector[k] === "[") {
      if (!hadSpace) return null; // compound [a][b] unsupported
      if (branch.length >= 2) return null; // >2-level chain unsupported
      i = k;
      continue;
    }
    return null; // unsupported combinator or token
  }
}
function bySelector(state, selector) {
  const trimmed = (selector ?? "").trim();
  const els = elements(state);
  // Ordinary hosted pages often expose class selectors rather than
  // data-testid. Model a single `.class` term used by Sauce Demo
  // extraction (`.inventory_details_name` / `.inventory_details_price`).
  const classMatch = /^\.([A-Za-z_][\w-]*)$/.exec(trimmed);
  if (classMatch) {
    return els.filter((el) => el.className === classMatch[1]);
  }
  const idMatch = /^#([A-Za-z_][\w-]*)$/.exec(trimmed);
  if (idMatch) {
    return els.filter((el) => el.id === idMatch[1]);
  }
  const branches = parseSelectorList(trimmed);
  if (!branches) return [];
  const hits = [];
  for (const ids of branches) {
    const target = ids[ids.length - 1];
    const container = ids.length > 1 ? ids[ids.length - 2] : undefined;
    for (const el of els) {
      if (el.testid === target
        && (container === undefined || el.container === container)
        && !hits.includes(el)) hits.push(el);
    }
  }
  // Preserve DOM order across branches, like querySelectorAll.
  return els.filter((el) => hits.includes(el));
}

const [cmd, ...rest] = args;
const state = load();
if (cmd === "--version" || cmd === "version") {
  console.log("agent-browser 0.45.1-fake");
  process.exit(0);
}
if (state.closed && cmd !== "open") fail("browser is closed");

switch (cmd) {
  case "open": {
    const opened = rest[0] ?? "";
    const fresh = catalogCheckoutMode()
      ? {
          page: process.env.FAKE_AGENT_BROWSER_CATALOG_CHECKOUT_PAGE ?? "inventory",
          url: opened || "http://127.0.0.1:4176/",
          values: {}, cart: 0, orders: 1, sessionUser: "",
          refs: {}, closed: false, sauceCart: [], sauceProduct: "",
        }
      : catalogMode()
      ? {
          page: "list",
          url: opened || "http://127.0.0.1:4175/",
          values: {}, cart: 0, orders: 1, sessionUser: "",
          refs: {}, closed: false, sauceCart: [], sauceProduct: "",
        }
      : sauceMode() || indistinguishableMode()
      ? {
          page: sauceLoginMode() ? "login" : "inventory",
          url: opened || (sauceLoginMode()
            ? "https://www.saucedemo.com/"
            : "https://www.saucedemo.com/inventory.html"),
          values: {}, cart: 0, orders: 1,
          sessionUser: sauceLoginMode() ? "" : "sauce",
          refs: {}, closed: false, sauceCart: [], sauceProduct: "",
        }
      : {
          page: "login", url: rest[0] ?? "about:blank", values: {}, cart: 0,
          orders: 1, sessionUser: "", refs: {}, closed: false,
          sauceCart: [], sauceProduct: "",
        };
    save(fresh);
    console.log("✓ RIFT Demo Shop");
    console.log(`  ${fresh.url}`);
    break;
  }
  case "close": {
    state.closed = true; save(state);
    console.log("✓ Browser closed");
    break;
  }
  case "snapshot": {
    const selIdx = rest.indexOf("-s");
    let els = elements(state).filter((el) => !el.hidden);
    if (selIdx >= 0) {
      const ids = parseSelectorList(rest[selIdx + 1] ?? "")?.[0] ?? [];
      // Snapshot scope supports one exact container testid; invalid or
      // unsupported selectors match nothing (never global elements).
      els = ids.length === 1
        ? els.filter((e) => e.container === ids[0]) : [];
    }
    let refs = {};
    let lines = [];
    if (sauceMode() || indistinguishableMode()) {
      ({ lines, refs } = sauceSnapshotLines(state, els));
    } else if ((decoyV2Mode() || decoyLegacyMode()) && state.page === "orders") {
      ({ lines, refs } = decoySnapshotLines(els));
    } else if (catalogMode() || catalogCheckoutMode()) {
      ({ lines, refs } = catalogSnapshotLines(els));
    } else {
      els.forEach((el, i) => {
        const ref = `e${i + 1}`;
        refs[ref] = el.id;
        lines.push(`- ${el.role} "${el.name}" [ref=${ref}]`
          + (el.testid ? ` hint="data-testid:${el.testid}"` : ""));
      });
    }
    state.refs = refs; save(state);
    if (rest.includes("--json")) {
      const refsObj = {};
      for (const [ref, id] of Object.entries(refs)) {
        const el = els.find((item) => item.id === id)
          ?? (id === "products-heading"
            ? { role: "heading", name: "Products" } : undefined);
        if (el) refsObj[ref] = { role: el.role === "text" ? "text" : el.role, name: el.name };
      }
      json({ origin: state.url, refs: refsObj, snapshot: lines.join("\n") });
    } else console.log(lines.join("\n"));
    break;
  }
  case "find": {
    const [locator, value, action = "click", ...tail] = rest;
    const exact = tail.includes("--exact") || rest.includes("--exact");
    const nameIdx = rest.indexOf("--name");
    const name = nameIdx >= 0 ? rest[nameIdx + 1] : undefined;
    let hits = [];
    if (locator === "role") {
      hits = elements(state).filter((e) => e.role === value
        && (name === undefined || (exact ? e.name === name
          : e.name.toLowerCase().includes(name.toLowerCase()))));
    } else if (locator === "testid") {
      hits = elements(state).filter((e) => e.testid === value);
    } else fail(`unsupported locator ${locator}`);
    if (hits.length === 0) fail(`No element found: find ${locator} ${value}`);
    const el = hits[0]; // real CLI clicks first on ambiguity; adapter must prevent
    if (action === "click") { click(state, el); save(state); console.log("✓ Done"); }
    else if (action === "fill") {
      // fill text is the first tail token that is not a flag/value pair
      const text = tail.find((t) => !t.startsWith("--") && t !== name) ?? "";
      fill(state, el, text); save(state); console.log("✓ Done");
    } else if (action === "text") console.log(el.text);
    else fail(`unsupported find action ${action}`);
    break;
  }
  case "click": case "fill": {
    const target = rest[0] ?? "";
    let el;
    if (target.startsWith("@")) {
      const id = state.refs[target.slice(1)];
      el = elements(state).find((e) => e.id === id);
    } else el = bySelector(state, target)[0];
    if (!el) fail(`Element not found: ${target}`);
    if (cmd === "click") click(state, el);
    else fill(state, el, rest[1] ?? "");
    save(state);
    console.log("✓ Done");
    break;
  }
  case "get": {
    const [what, selector] = rest;
    if (what === "url") { json({ url: state.url }); break; }
    if (what === "title") { json({ title: "RIFT Demo Shop" }); break; }
    let hits;
    if ((selector ?? "").startsWith("@")) {
      const id = state.refs[(selector ?? "").slice(1)];
      const el = elements(state).find((e) => e.id === id);
      hits = el ? [el] : [];
    } else {
      hits = bySelector(state, selector ?? "");
    }
    if (what === "count") { json({ count: hits.length, selector }); break; }
    if (hits.length === 0) fail(`Element not found: ${selector}`);
    if (what === "text") json({ text: hits[0].text, origin: state.url });
    else if (what === "value") json({ value: state.values[hits[0].id] ?? "" });
    else fail(`unsupported get ${what}`);
    break;
  }
  case "is": {
    const [what, selector] = rest;
    let hits;
    if ((selector ?? "").startsWith("@")) {
      const id = state.refs[(selector ?? "").slice(1)];
      const el = elements(state).find((e) => e.id === id);
      hits = el ? [el] : [];
    } else {
      hits = bySelector(state, selector ?? "");
    }
    if (hits.length === 0) {
      console.log(JSON.stringify({
        success: false, data: null, error: `Element not found: ${selector}`,
      }));
      process.exit(1);
    }
    const value = what === "visible" ? !hits[0].hidden : true;
    json({ [what]: value, origin: state.url });
    break;
  }
  case "eval": {
    const script = rest.find((a) => a !== "--json") ?? "";
    if (!script.includes("riftVisibleExtract")) fail("unsupported eval");
    const selMatch = /const selector = ("(?:\\.|[^"\\])*");/.exec(script);
    const selector = selMatch ? JSON.parse(selMatch[1]) : "";
    let hits;
    if (selector.startsWith("@")) {
      const id = state.refs[selector.slice(1)];
      const el = elements(state).find((e) => e.id === id);
      hits = el ? [el] : [];
    } else {
      hits = bySelector(state, selector);
    }
    const visible = hits.filter((el) => !el.hidden);
    json({
      result: {
        riftVisibleExtract: true,
        domCount: hits.length,
        visibleCount: visible.length,
        text: visible.length === 1 ? String(visible[0].text ?? "") : "",
      },
    });
    break;
  }
  case "wait": {
    const selector = rest.find((a) => !a.startsWith("--") && a !== "visible");
    if (selector && bySelector(state, selector).length === 0) {
      fail(`Element not found: ${selector}`);
    }
    console.log("✓ Done");
    break;
  }
  case "press": {
    log({ cmd: "press", key: rest[0] });
    console.log("✓ Done");
    break;
  }
  case "network": {
    // Real agent-browser v0.45.1 shapes:
    //   network requests --json -> {requests:[{requestId,method,url,status,resourceType}]}
    //   network request <id> --json -> request + responseBody
    // Opt-in fixture: FAKE_AGENT_BROWSER_NETWORK_JSON holds the full request
    // list including responseBody.
    const raw = process.env.FAKE_AGENT_BROWSER_NETWORK_JSON;
    let entries = [];
    try { entries = raw ? JSON.parse(raw) : []; } catch { entries = []; }
    if (!Array.isArray(entries)) entries = [];
    const action = rest[0];
    if (action === "requests") {
      const list = entries.map(({ responseBody: _body, ...entry }) => entry);
      if (rest.includes("--json")) json({ requests: list });
      else console.log(list.map((r) => `[${r.requestId}] ${r.method} ${r.url} ${r.status}`).join("\n"));
      break;
    }
    if (action === "request") {
      const id = rest.find((a) => a !== "request" && !a.startsWith("--"));
      const found = entries.find((r) => String(r.requestId) === String(id));
      if (!found) fail(`request not found: ${id ?? ""}`);
      if (rest.includes("--json")) json(found);
      else console.log(String(found.responseBody ?? ""));
      break;
    }
    fail(`unsupported network action ${action ?? ""}`);
    break;
  }
  case "screenshot": {
    const path = rest.find((a) => !a.startsWith("--"));
    if (!path) fail("screenshot needs a path");
    // Minimal PNG signature + marker; content is not a real capture.
    writeFileSync(path, Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from(`fake-screenshot page=${state.page}`),
    ]));
    if (rest.includes("--json")) json({ path });
    else console.log(`✓ Screenshot saved to ${path}`);
    break;
  }
  default:
    fail(`unknown command ${cmd ?? ""}`);
}
