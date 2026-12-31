// Multi-card checkout fixture. Credentials are fixture-only.
const USER = "checkout-user";
const PASS = "checkout-pass";
const PRODUCTS = [
  { id: "backpack", name: "Sauce Labs Backpack", price: "$29.99" },
  { id: "bike", name: "Sauce Labs Bike Light", price: "$9.99" },
  { id: "fleece", name: "Sauce Labs Fleece Jacket", price: "$49.99" },
];

const cart = [];

function show(id) {
  for (const section of document.querySelectorAll("section")) {
    section.hidden = section.id !== id;
  }
}

function renderInventory() {
  const list = document.getElementById("inventory-list");
  list.replaceChildren();
  for (const product of PRODUCTS) {
    const card = document.createElement("div");
    card.className = "inventory_item";
    const title = document.createElement("h2");
    title.textContent = product.name;
    const price = document.createElement("div");
    price.className = "inventory_item_price";
    price.textContent = product.price;
    const add = document.createElement("button");
    add.type = "button";
    add.textContent = cart.includes(product.id) ? "Remove" : "Add to cart";
    add.addEventListener("click", () => {
      const index = cart.indexOf(product.id);
      if (index >= 0) cart.splice(index, 1);
      else cart.push(product.id);
      document.getElementById("cart-count").textContent = String(cart.length);
      renderInventory();
    });
    card.append(title, price, add);
    list.append(card);
  }
}

function renderCart() {
  const lines = document.getElementById("cart-lines");
  lines.replaceChildren();
  for (const id of cart) {
    const product = PRODUCTS.find((item) => item.id === id);
    const item = document.createElement("li");
    item.textContent = product ? product.name : id;
    lines.append(item);
  }
}

document.getElementById("login-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const user = document.getElementById("user-name").value;
  const pass = document.getElementById("password").value;
  if (user === USER && pass === PASS) {
    renderInventory();
    show("page-inventory");
  } else {
    document.getElementById("login-error").textContent =
      "Username and password do not match";
  }
});

document.getElementById("cart-link").addEventListener("click", (event) => {
  event.preventDefault();
  renderCart();
  show("page-cart");
});
document.getElementById("continue-shopping").addEventListener("click", () => {
  renderInventory();
  show("page-inventory");
});
document.getElementById("checkout").addEventListener("click", () => {
  show("page-checkout");
});
document.getElementById("checkout-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const first = document.getElementById("first-name").value.trim();
  const last = document.getElementById("last-name").value.trim();
  const postal = document.getElementById("postal-code").value.trim();
  if (!first || !last || !postal) {
    document.getElementById("checkout-error").textContent =
      "Error: First Name, Last Name and Zip are required";
    return;
  }
  document.getElementById("overview-items").textContent =
    `${cart.length} item(s) ready`;
  show("page-overview");
});
document.getElementById("finish").addEventListener("click", () => {
  show("page-complete");
});
