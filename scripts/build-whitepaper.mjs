#!/usr/bin/env node
// Builds the official white paper PDF (A4) from docs/whitepaper/whitepaper.html.
//
//   node scripts/build-whitepaper.mjs [out.pdf]     default: landing/public/fedora-whitepaper.pdf
//
// Needs Chromium for Playwright (installed for categories/software-browser) and poppler-utils
// (pdftotext, pdfunite). The cover is rendered without a footer; the body gets page numbers, and the
// contents page is filled in from where each section actually lands (two passes).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "docs/whitepaper/whitepaper.html");
const out = path.resolve(
  process.argv[2] ?? path.join(root, "landing/public/fedora-whitepaper.pdf"),
);
const require = createRequire(path.join(root, "categories/software-browser/package.json"));
const { chromium } = require("playwright-core");

const footer = `<div style="width:100%;font-family:Helvetica,Arial,sans-serif;font-size:7px;color:#8b8b95;padding:0 16mm;display:flex;justify-content:space-between;">
  <span>Fedora white paper · v1.0 · December 2026 · testnet only</span><span><span class="pageNumber"></span></span></div>`;

const norm = (s) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const tmp = mkdtempSync(path.join(tmpdir(), "fedora-wp-"));

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(src).href, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);

  const renderBody = async (file) => {
    const style = await page.addStyleTag({ content: "#cover{display:none!important}" });
    await page.pdf({
      path: file,
      format: "A4",
      preferCSSPageSize: true,
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: footer,
    });
    await style.evaluate((el) => el.remove());
  };

  // Pass 1: find the page each section starts on.
  const bodyPdf = path.join(tmp, "body.pdf");
  await renderBody(bodyPdf);
  const pages = Number(
    /Pages:\s+(\d+)/.exec(execFileSync("pdfinfo", [bodyPdf], { encoding: "utf8" }))?.[1],
  );
  const text = Array.from({ length: pages }, (_, i) =>
    norm(
      execFileSync("pdftotext", ["-f", String(i + 1), "-l", String(i + 1), bodyPdf, "-"], {
        encoding: "utf8",
      }),
    ),
  );
  const sections = await page.$$eval("main section[id]", (els) =>
    els.map((e) => {
      const kicker = e.querySelector(".kicker")?.textContent ?? "";
      return { id: e.id, title: kicker + (e.querySelector("h2")?.textContent ?? "") };
    }),
  );
  const found = {};
  for (const s of sections) {
    const at = text.findIndex((t, i) => i > 0 && t.includes(norm(s.title)));
    if (at < 0) throw new Error(`section "${s.title}" not found in the rendered PDF`);
    found[s.id] = at + 1;
  }
  await page.evaluate((map) => {
    for (const el of document.querySelectorAll(".toc .pg"))
      el.textContent = String(map[el.dataset.for] ?? "");
  }, found);

  // Pass 2: the body with real page numbers, then the cover, then merge.
  await renderBody(bodyPdf);
  const coverPdf = path.join(tmp, "cover.pdf");
  const coverStyle = await page.addStyleTag({
    content: "@page{margin:0} main{display:none!important}",
  });
  await page.pdf({
    path: coverPdf,
    format: "A4",
    preferCSSPageSize: true,
    printBackground: true,
    pageRanges: "1",
  });
  await coverStyle.evaluate((el) => el.remove());

  execFileSync("pdfunite", [coverPdf, bodyPdf, out]);
  const total = /Pages:\s+(\d+)/.exec(execFileSync("pdfinfo", [out], { encoding: "utf8" }))?.[1];
  console.log(
    `wrote ${path.relative(root, out)}: ${total} pages (${(readFileSync(out).length / 1024).toFixed(0)} KiB)`,
  );
  console.log(
    Object.entries(found)
      .map(([k, v]) => `${k}=${v}`)
      .join(" "),
  );
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
