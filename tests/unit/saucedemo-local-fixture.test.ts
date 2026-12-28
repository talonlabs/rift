import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const html = readFileSync(resolve("tests/fixtures/saucedemo/index.html"), "utf8");
const app = readFileSync(resolve("tests/fixtures/saucedemo/app.js"), "utf8");
const catalog = readFileSync(resolve("tests/fixtures/public-catalog/index.html"), "utf8");
const project = readFileSync(resolve("examples/saucedemo/project/rift.yaml"), "utf8");
const scenario = readFileSync(
  resolve("examples/saucedemo/project/scenarios/product.view_flow.yaml"), "utf8");

describe("local Sauce Demo-shaped fixture", () => {
  it("has no data-testid and exposes CSS product name and price", () => {
    expect(html).not.toMatch(/\sdata-testid=/);
    expect(html).toContain("inventory_details_name");
    expect(html).toContain("inventory_details_price");
    expect(html).toContain("Open Menu");
    expect(html).toContain("Checkout");
    expect(html).toContain("Cart");
    expect(app).toContain("View details for");
    expect(app).toContain("Sauce Labs Backpack");
    expect(app).toContain("$29.99");
    expect(app).toContain("Add to cart");
  });

  it("declares a read-only Sauce Demo policy and CSS extraction", () => {
    expect(project).toContain('read_terms:');
    expect(project).toContain('"View details"');
    expect(project).toContain('"Checkout"');
    expect(project).toContain('"Add to cart"');
    expect(project).toContain('"Cart"');
    expect(scenario).toContain('value: ".inventory_details_name"');
    expect(scenario).toContain('value: ".inventory_details_price"');
    expect(scenario).toContain("stable non-price anchor");
  });

  it("keeps the second catalog fixture free of data-testid", () => {
    expect(catalog).not.toMatch(/\sdata-testid=/);
    expect(catalog).toContain("A Light in the Attic");
    expect(catalog).toContain("product_title");
  });

  it("gives real mode a hosted catalog project that matches books.toscrape.com", () => {
    const hosted = readFileSync(
      resolve("tests/fixtures/books-toscrape/project/recipes/catalog.open.web.yaml"), "utf8");
    const assertion = readFileSync(
      resolve("tests/fixtures/books-toscrape/project/assertions/catalog.listed.yaml"), "utf8");
    const profile = readFileSync(
      resolve("tests/fixtures/books-toscrape/project/rift.yaml"), "utf8");
    expect(hosted).toContain("All products");
    expect(assertion).toContain("All products");
    expect(profile).toContain("/catalogue/a-light-in-the-attic_1000/index.html");
    expect(profile).toContain("https://books.toscrape.com/");
  });
});
