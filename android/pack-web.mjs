import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";

const require = createRequire(import.meta.url);
const JavaScriptObfuscator = require("javascript-obfuscator");
const root = path.resolve("android/app/src/main/assets");
const htmlPath = process.argv[2];
const staticDir = path.resolve(".vercel/output/static");
if (!htmlPath || !fs.existsSync(htmlPath)) {
  console.error("Missing rendered index.html");
  process.exit(1);
}
const hardenOpts = {
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: "hexadecimal",
  renameGlobals: false,
  renameProperties: false,
  selfDefending: false,
  simplify: true,
  splitStrings: false,
  stringArray: true,
  stringArrayCallsTransform: false,
  stringArrayEncoding: ["base64"],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 1,
  stringArrayWrappersChainedCalls: false,
  stringArrayThreshold: 0.75,
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
  target: "browser",
  reservedNames: ["^__kiln", "^KilnNative"],
  reservedStrings: ["__kilnHead", "__kilnChunk", "__kilnEnd", "__kilnBack", "__kilnInstall", "__kilnFetchPatched", "__kilnTool", "__kilnOnTool", "__kilnBox", "KilnNative", "kilnTool"],
};

function harden(code, sourceType) {
  const out = JavaScriptObfuscator.obfuscate(code, { ...hardenOpts, sourceType }).getObfuscatedCode();
  if (code.includes("api.openai.com") && out.includes("api.openai.com")) {
    console.error("Obfuscation left provider hosts readable");
    process.exit(1);
  }
  return out;
}

function assertBridge(code) {
  const sandbox = {
    location: {
      hostname: "appassets.androidplatform.net",
      pathname: "/",
      href: "https://appassets.androidplatform.net/",
      origin: "https://appassets.androidplatform.net",
    },
    history: { replaceState() {} },
    KilnNative: { request() {}, cancel() {} },
    document: { addEventListener() {} },
  };
  sandbox.window = sandbox;
  sandbox.fetch = function () {
    return Promise.resolve();
  };
  vm.runInContext(code, vm.createContext(sandbox), { timeout: 2000 });
  for (const name of ["__kilnHead", "__kilnChunk", "__kilnEnd", "__kilnInstall", "__kilnTool"]) {
    if (typeof sandbox[name] !== "function") {
      console.error("Obfuscation dropped " + name);
      process.exit(1);
    }
  }
}

fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });
const bridge = harden(fs.readFileSync(path.resolve("android/bridge.js"), "utf8"), "script");
assertBridge(bridge);
let html = fs.readFileSync(htmlPath, "utf8");
html = html.replace(/<script src="https:\/\/grok\.com\/grok-app-builder\/extensions\.js"[^>]*><\/script>/g, "");
const shim =
  "<script>window.__kilnBox=window.__kilnBox||{};window.__kilnTool=function(id,b64){var text='';try{var bin=atob(b64);var out=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);text=new TextDecoder().decode(out);}catch(e){text='';}window.__kilnBox[id]=text;var fn=window.__kilnOnTool;if(typeof fn==='function')fn(id,text);};</script>";
html = html.replace(/<head([^>]*)>/, `<head$1><script>${bridge}</script>${shim}`);
html = html.replaceAll('src="/favicon.svg"', 'src="favicon.svg"');
html = html.replaceAll('href="/favicon.svg"', 'href="favicon.svg"');
fs.writeFileSync(path.join(root, "index.html"), html);
const walk = (dir) => {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) {
      walk(full);
      continue;
    }
    const rel = path.relative(staticDir, full);
    if (rel.endsWith(".html")) continue;
    const destRel = rel.startsWith(`assets${path.sep}`) ? rel.slice(`assets${path.sep}`.length) : rel;
    const dest = path.join(root, destRel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(full, dest);
  }
};
walk(staticDir);
for (const name of fs.readdirSync(root)) {
  if (!name.endsWith(".js") || name.startsWith("index-")) continue;
  const dest = path.join(root, name);
  const code = fs.readFileSync(dest, "utf8");
  const sourceType = code.trimStart().startsWith("import") ? "module" : "script";
  const out = harden(code, sourceType);
  if (code.includes('from"./') && !out.includes("index-")) {
    console.error("Obfuscation broke a script import");
    process.exit(1);
  }
  fs.writeFileSync(dest, out);
  const checked = spawnSync(process.execPath, ["--check", dest], { encoding: "utf8" });
  if (checked.status !== 0) {
    console.error(checked.stderr || "Obfuscated script failed to parse");
    process.exit(1);
  }
}
const needed = fs.readFileSync(path.join(root, "index.html"), "utf8").match(/\/assets\/[^"' )]+/g) || [];
const missing = needed
  .map((item) => item.replace(/^\/assets\//, ""))
  .filter((item) => !fs.existsSync(path.join(root, item)));
if (missing.length) {
  console.error(missing.join("\n"));
  process.exit(1);
}
const packed = fs.readFileSync(path.join(root, "index.html"), "utf8");
if (packed.includes("api.openai.com") || packed.includes("api.groq.com")) {
  console.error("Packed page is not hardened");
  process.exit(1);
}
console.log("packed", fs.readdirSync(root).length, "files");
