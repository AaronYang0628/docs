// Write a self-contained file to stdout. Keep scripts and CSS pinned by CSP.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const hash = text => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const css = read("panel.css");
const scripts = ["simulation.js", "panel.js"].map(read);
let page = read("index.html")
    .replace("style-src 'self'", `style-src ${hash(css)}`)
    .replace("script-src 'self'", `script-src ${scripts.map(hash).join(" ")}`)
    .replace('<link rel="stylesheet" href="panel.css">', () => `<style>${css}</style>`);
for (const script of scripts) {
    page = page.replace(/<script src="[^"]+"><\/script>/, () => `<script>${script}</script>`);
}
process.stdout.write(page);
