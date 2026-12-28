const BOOKS = {
  light: { title: "A Light in the Attic", price: "£51.77" },
  tshirt: { title: "Tipping the Velvet", price: "£53.74" },
};

function show(id) {
  for (const section of document.querySelectorAll("section")) {
    section.hidden = section.id !== id;
  }
}

function openBook(id) {
  const book = BOOKS[id] ?? BOOKS.light;
  document.getElementById("detail-title").textContent = book.title;
  document.getElementById("detail-price").textContent = book.price;
  show("page-detail");
}

for (const link of document.querySelectorAll(".book-link")) {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    const id = new URL(link.href, location.origin).searchParams.get("id") ?? "light";
    openBook(id);
  });
}

document.getElementById("back-catalog").addEventListener("click", (event) => {
  event.preventDefault();
  show("page-list");
});

const params = new URLSearchParams(location.search);
if (location.pathname.endsWith("book.html") && params.get("id")) {
  openBook(params.get("id"));
}
