/**
 * A synthetic staging shop for browser-replay-v1 (tests and demos only). Two releases: "healthy" and
 * "broken" (the cart total ignores the second item). Synthetic login only; nothing is ever bought.
 */
import { createServer, type Server } from "node:http";
import { sha256Label } from "@fedora/domain";

export type Release = "healthy" | "broken";
export const revisionOf = (r: Release) => sha256Label(`fedora-staging-shop-${r}`);
export const SYNTHETIC_USER = { email: "demo@example.test", password: "synthetic-only" };

const page = (title: string, body: string, script = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}<script>${script}</script></body></html>`;

function html(release: Release, path: string): string | null {
  if (path === "/")
    return page(
      "Shop",
      `<h1 data-testid="title">Synthetic shop</h1><a data-testid="login-link" href="/login">Sign in</a>`,
    );
  if (path === "/login")
    return page(
      "Sign in",
      `<input data-testid="email"><input data-testid="password" type="password"><button data-testid="sign-in">Sign in</button><p data-testid="error"></p>`,
      `document.querySelector('[data-testid=sign-in]').onclick = () => {
         const ok = document.querySelector('[data-testid=email]').value === ${JSON.stringify(SYNTHETIC_USER.email)} &&
                    document.querySelector('[data-testid=password]').value === ${JSON.stringify(SYNTHETIC_USER.password)};
         if (ok) location.href = '/shop'; else document.querySelector('[data-testid=error]').textContent = 'Wrong credentials';
       };`,
    );
  if (path === "/shop")
    return page(
      "Products",
      `<button data-testid="add-lamp">Lamp 19.99</button><button data-testid="add-desk">Desk 149.00</button>
       <span data-testid="cart-count">0</span><a data-testid="checkout" href="/checkout">Checkout</a>`,
      `const add = (p) => { const c = JSON.parse(sessionStorage.cart || '[]'); c.push(p); sessionStorage.cart = JSON.stringify(c);
         document.querySelector('[data-testid=cart-count]').textContent = String(c.length); };
       document.querySelector('[data-testid=add-lamp]').onclick = () => add(19.99);
       document.querySelector('[data-testid=add-desk]').onclick = () => add(149.00);
       document.querySelector('[data-testid=cart-count]').textContent = String(JSON.parse(sessionStorage.cart || '[]').length);`,
    );
  if (path === "/checkout")
    return page(
      "Checkout",
      `<p>Total: <span data-testid="total"></span></p><p data-testid="note">Synthetic checkout: nothing is charged.</p>`,
      `const c = JSON.parse(sessionStorage.cart || '[]');
       const items = ${release === "broken" ? "c.slice(0, 1)" : "c"};
       document.querySelector('[data-testid=total]').textContent = items.reduce((a, b) => a + b, 0).toFixed(2);`,
    );
  return null;
}

export async function startStagingShop(
  release: Release,
  listen: { host?: string; port?: number } = {},
): Promise<{
  url: string;
  revision: string;
  setRelease(r: Release): void;
  close(): Promise<void>;
}> {
  let current = release;
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0] as string;
    if (path === "/__fixture/revision") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ revision: revisionOf(current) }));
    }
    if (path === "/old-checkout") {
      res.statusCode = 302;
      res.setHeader("location", "/checkout");
      return res.end();
    }
    const body = html(current, path);
    res.statusCode = body ? 200 : 404;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(body ?? page("Not found", "<h1>Not found</h1>"));
  });
  const host = listen.host ?? "127.0.0.1";
  await new Promise<void>((r) => server.listen(listen.port ?? 0, host, r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`,
    get revision() {
      return revisionOf(current);
    },
    setRelease: (r) => {
      current = r;
    },
    close: () => new Promise((r) => server.close(() => r())),
  };
}
