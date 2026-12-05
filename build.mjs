import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const css = readFileSync(".build/app.css", "utf8");
const js = readFileSync(".build/app.js", "utf8");

const safe = (s) => s.replace(/<\/script/gi, "<\\/script");

const favicon =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%234f46e5'/%3E%3Ctext x='32' y='42' font-family='Arial,Helvetica,sans-serif' font-size='24' font-weight='bold' fill='white' text-anchor='middle'%3EIT%3C/text%3E%3C/svg%3E";

const html = `<!doctype html>
<html lang="uz">
  <head>
    <meta charset="utf-8" />
    <meta
      name="viewport"
      content="width=device-width, initial-scale=1, viewport-fit=cover"
    />
    <meta name="color-scheme" content="light" />
    <meta name="theme-color" content="#4f46e5" />
    <meta
      name="description"
      content="IT va raqamlashtirish bo'limi uchun mintaqaviy topshiriqlar, tuman tashriflari va platforma joriy etish nazorati."
    />
    <meta name="application-name" content="Nazorat CRM" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-title" content="Nazorat" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <meta name="format-detection" content="telephone=no" />
    <title>Nazorat CRM — mintaqaviy topshiriqlar va nazorat</title>
    <link rel="manifest" href="./manifest.json" />
    <link rel="apple-touch-icon" href="./apple-touch-icon.png" />
    <link rel="icon" type="image/png" sizes="192x192" href="./icon-192.png" />
    <link rel="icon" href="${favicon}" />
    <style>${css}</style>
  </head>
  <body>
    <div id="root"></div>
    <noscript>
      <div style="padding:24px;font-family:system-ui,sans-serif">
        Ushbu ilova ishlashi uchun brauzerda JavaScript yoqilgan bo'lishi kerak.
      </div>
    </noscript>
    <script>${safe(js)}</script>
    <script>
      if ("serviceWorker" in navigator && location.protocol !== "file:") {
        window.addEventListener("load", function () {
          navigator.serviceWorker.register("./sw.js").catch(function () {});
        });
      }
    </script>
  </body>
</html>
`;

writeFileSync("index.html", html);

/* GitHub Pages / PWABuilder uchun faqat kerakli fayllar: dist/ */
const PUBLISH_FILES = [
  "index.html",
  "manifest.json",
  "sw.js",
  "icon.svg",
  "icon-192.png",
  "icon-512.png",
  "apple-touch-icon.png",
];
mkdirSync("dist", { recursive: true });
PUBLISH_FILES.forEach((file) => copyFileSync(file, `dist/${file}`));
writeFileSync("dist/.nojekyll", "");

/* Android TWA uchun Digital Asset Links: public/ dan dist/ ga ko'chiriladi */
mkdirSync("dist/.well-known", { recursive: true });
copyFileSync("public/.well-known/assetlinks.json", "dist/.well-known/assetlinks.json");

console.log(
  `index.html yaratildi — ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB (js ${(
    Buffer.byteLength(js) / 1024
  ).toFixed(1)} KB, css ${(Buffer.byteLength(css) / 1024).toFixed(1)} KB)`
);
console.log(`dist/ yangilandi — ${PUBLISH_FILES.length} ta fayl + .nojekyll`);
