import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "node_modules/@pierre/vscode-icons/icons");
const dest = path.join(root, "public/file-icons");
const theme = JSON.parse(fs.readFileSync(path.join(srcDir, "theme-complete.json"), "utf8"));
fs.mkdirSync(dest, { recursive: true });

const copied = new Set();
function urlFor(id) {
    const rel = theme.iconDefinitions[id].iconPath.replace(/^\.\//, "");
    if (!copied.has(rel)) {
        fs.copyFileSync(path.join(srcDir, rel), path.join(dest, rel));
        copied.add(rel);
    }
    return `/file-icons/${rel}`;
}

const extensions = {};
for (const [ext, id] of Object.entries(theme.fileExtensions)) extensions[ext] = urlFor(id);
const names = {};
for (const [name, id] of Object.entries(theme.fileNames)) names[name] = urlFor(id);

const manifest = {
    file: urlFor(theme.file),
    folder: urlFor(theme.folder),
    folderOpen: urlFor(theme.folderExpanded),
    extensions,
    names,
};
fs.writeFileSync(path.join(root, "lib/ui/icons/pierre-complete.json"), JSON.stringify(manifest));
console.log(`copied ${copied.size} icons`);
