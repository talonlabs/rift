// Local Sauce Demo-shaped fixture. Credentials are fixture-only.
const USER = "fixture-user";
const PASS = "fixture-pass";
const PRODUCTS = [
  { id: "backpack", name: "Sauce Labs Backpack", price: "$29.99" },
  { id: "bike", name: "Sauce Labs Bike Light", price: "$9.99" },
  { id: "fleece", name: "Sauce Labs Fleece Jacket", price: "$49.99" },
];

function show(id) {
  for (const section of document.querySelectorAll("section")) {
    section.hidden = section.id !== id;
  }
}

function productById(id) {
  return PRODUCTS.find((item) => item.id === id) ?? PRODUCTS[0];
}

function renderInventory() {
  const list = document.getElementById("inventory-list");
  list.replaceChildren();
  for (const product of PRODUCTS) {
    const card = document.createElement("div");
    card.className = "inventory_item";
    const image = document.createElement("button");
    image.type = "button";
    image.setAttribute("aria-label", `View details for ${product.name}`);
    image.textContent = product.name;
    image.addEventListener("click", () => openDetail(product.id));
    const title = document.createElement("button");
    title.type = "button";
    title.setAttribute("aria-label", `View details for ${product.name}`);
    title.textContent = product.name;
    title.addEventListener("click", () => openDetail(product.id));
    const price = document.createElement("div");
    price.className = "inventory_item_price";
    price.textContent = product.price;
    const add = document.createElement("button");
    add.type = "button";
    add.textContent = "Add to cart";
    card.append(image, title, price, add);
    list.append(card);
  }
}

function openDetail(id) {
  const product = productById(id);
  document.getElementById("detail-name").textContent = product.name;
  document.getElementById("detail-price").textContent = product.price;
  show("page-detail");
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

document.getElementById("back-products").addEventListener("click", () => {
  show("page-inventory");
});
document.getElementById("cart-link").addEventListener("click", (event) => {
  event.preventDefault();
  show("page-cart");
});
document.getElementById("checkout").addEventListener("click", () => {
  // Present so policy can deny it; the fixture never completes a purchase.
});
