/**
 * Synthetic, public datasets for data-transform-v1 (gold cases, conformance, the reference demo). No
 * real person or company: names, emails and SKUs are invented.
 */
import type { TransformInput } from "./recipe.ts";

export const CUSTOMERS: TransformInput = {
  dataset: {
    format: "csv",
    content:
      "Customer ID,Email,Name,Country,Signup Date,Balance\r\n" +
      "1001, Alice@Example.com ,Alice  Smith,us,2026-01-15,120.505\r\n" +
      '1002,bob@example.com,"Bob, Jr.",gb,15.02.2026,80\r\n' +
      "1003,carol@example.com,=cmd(),de,2026/03/01,\r\n" +
      "1001,alice@example.com,Alice Smith,US,2026-01-15,120.51\r\n" +
      "1004,dave@example.com,Dave,fr,2026-02-30,10\r\n" +
      "1005,,Eve,es,2026-04-01,5.5\r\n" +
      "1006,frank@example.com,Frank,it,2026-04-02,abc\r\n" +
      "1007,grace@example.com,Grace,nl,2028-02-29,-0.004\r\n" +
      "1008,heidi@example.com,Heidi\r\n",
  },
  recipe: {
    id: "normalize-dedupe-v1",
    columns: [
      { name: "customer_id", source: "Customer ID", type: "integer", required: true },
      { name: "email", source: "Email", type: "string", required: true, case: "lower" },
      { name: "name", source: "Name", type: "string", required: true },
      { name: "country", source: "Country", type: "string", required: true, case: "upper" },
      { name: "signup_date", source: "Signup Date", type: "date", required: true },
      { name: "balance", source: "Balance", type: "decimal", required: false, decimals: 2 },
    ],
    keyColumns: ["customer_id"],
    dedupe: "keep-first",
    totals: ["balance"],
  },
};

export const PRODUCTS: TransformInput = {
  dataset: {
    format: "csv",
    content:
      "sku,title,unit_price,stock\n" +
      "ab-100,Desk lamp,19.995,12\n" +
      "AB-101,  Cable   tidy ,4.5,+040\n" +
      "ab-100,Desk lamp (dup),19.99,12\n" +
      'cd-200,"Notebook ""A5""",2,-3\n',
  },
  recipe: {
    id: "normalize-dedupe-v1",
    columns: [
      { name: "sku", source: "sku", type: "string", required: true, case: "upper" },
      { name: "title", source: "title", type: "string", required: true },
      { name: "unit_price", source: "unit_price", type: "decimal", required: true, decimals: 2 },
      { name: "stock", source: "stock", type: "integer", required: true },
    ],
    keyColumns: ["sku"],
    dedupe: "keep-first",
    totals: ["unit_price", "stock"],
  },
};

/** Every row is invalid: a correct delivery is a header-only file. */
export const ALL_INVALID: TransformInput = {
  dataset: { format: "csv", content: "id,amount\nx1,1\nx2,2\n" },
  recipe: {
    id: "normalize-dedupe-v1",
    columns: [
      { name: "id", source: "id", type: "integer", required: true },
      { name: "amount", source: "amount", type: "integer", required: true },
    ],
    keyColumns: ["id"],
    dedupe: "keep-first",
    totals: ["amount"],
  },
};
