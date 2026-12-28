import { spawn, spawnSync } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveToken } from "./auth.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHAPE_ROOT = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(SHAPE_ROOT, "..");
const TAURI_DIR = path.join(SHAPE_ROOT, "src-tauri");
const API_BASE = (
  process.env.NEXT_PUBLIC_SHAPE_WEBSITE_URL || "https://www.useshape.org"
).replace(/\/$/, "");
const APP_VERSION = JSON.parse(
  await readFile(path.join(SHAPE_ROOT, "package.json"), "utf8"),
).version;

async function envFileValue(file, key) {
  try {
    const text = await readFile(file, "utf8");
    const line = text.split(/\r?\n/).find((l) => l.startsWith(`${key}=`));
    if (!line) return null;
    return line.slice(key.length + 1).trim().replace(/^["']|["']$/g, "") || null;
  } catch {
    return null;
  }
}

async function buildSecret() {
  if (process.env.SHAPE_CLOUD_BUILD_SECRET?.trim()) {
    return process.env.SHAPE_CLOUD_BUILD_SECRET.trim();
  }
  const files = [
    path.join(SHAPE_ROOT, ".env.local"),
    path.join(SHAPE_ROOT, ".env"),
    path.join(REPO_ROOT, "website", ".env.local"),
    path.join(REPO_ROOT, "website", ".env"),
    path.join(REPO_ROOT, "server", ".env"),
  ];
  for (const file of files) {
    const value = await envFileValue(file, "SHAPE_CLOUD_BUILD_SECRET");
    if (value) return value;
  }
  return null;
}

function parseArgs(argv) {
  const out = {
    login: false,
    files: [],
    prompt: null,
    ids: null,
    limit: null,
    excludeHoldout: false,
    focus: false,
    plain: false,
    tools: false,
    openrouter: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--login") out.login = true;
    else if (arg === "--file" || arg === "-f") out.files.push(argv[++i]);
    else if (arg === "--prompt" || arg === "-p") out.prompt = argv[++i];
    else if (arg === "--ids") out.ids = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--limit") out.limit = Number(argv[++i]);
    else if (arg === "--exclude-holdout") out.excludeHoldout = true;
    else if (arg === "--focus") out.focus = true;
    else if (arg === "--tools") out.tools = true;
    else if (arg === "--plain") out.plain = true;
    else if (arg === "--openrouter") out.openrouter = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (!arg.startsWith("-")) out.prompt = out.prompt ? `${out.prompt} ${arg}` : arg;
  }
  return out;
}

function printHelp() {
  console.error(`Shape validation harness

Usage:
  npm run validate:prompt -- --focus
  npm run validate:prompt -- --tools --ids read-note,list-folder

Flags:
  --focus          simple and small edit checks
  --tools          one prompt per tool
  --ids a,b        run only these prompt ids
  --limit N        first N prompts
  --openrouter     use OPENROUTER_API_KEY when Shape Auto quota is exhausted
  --plain          no live progress bar
  --login          refresh the saved access token
`);
}

async function loadIndex() {
  return JSON.parse(await readFile(path.join(HERE, "prompts", "index.json"), "utf8"));
}

async function selectedPrompts(args) {
  if (args.prompt) {
    return [{ id: "adhoc", text: args.prompt, expect: "files" }];
  }
  if (args.files.length) {
    const out = [];
    for (const file of args.files) {
      const full = path.isAbsolute(file) ? file : path.join(HERE, file);
      out.push({
        id: path.basename(full, path.extname(full)),
        text: await readFile(full, "utf8"),
        expect: "files",
      });
    }
    return out;
  }
  const index = args.tools
    ? JSON.parse(await readFile(path.join(HERE, "prompts", "tools.json"), "utf8"))
    : args.focus
    ? JSON.parse(await readFile(path.join(HERE, "prompts", "focus.json"), "utf8"))
    : await loadIndex();
  let items = index;
  if (args.ids?.length) {
    const want = new Set(args.ids);
    const pools = [index];
    if (!args.tools && !args.focus) {
      pools.push(
        JSON.parse(await readFile(path.join(HERE, "prompts", "tools.json"), "utf8")),
        JSON.parse(await readFile(path.join(HERE, "prompts", "focus.json"), "utf8")),
      );
    } else {
      pools.push(
        JSON.parse(await readFile(path.join(HERE, "prompts", "index.json"), "utf8")),
        JSON.parse(await readFile(path.join(HERE, "prompts", "tools.json"), "utf8")),
        JSON.parse(await readFile(path.join(HERE, "prompts", "focus.json"), "utf8")),
      );
    }
    const seen = new Set();
    items = [];
    for (const pool of pools) {
      for (const item of pool) {
        if (want.has(item.id) && !seen.has(item.id)) {
          seen.add(item.id);
          items.push(item);
        }
      }
    }
  }
  if (args.excludeHoldout) {
    const holdout = JSON.parse(await readFile(path.join(HERE, "prompts", "holdout.json"), "utf8"));
    const skip = new Set(holdout.ids || []);
    items = items.filter((item) => !skip.has(item.id));
  }
  if (args.limit > 0) items = items.slice(0, args.limit);
    const out = [];
  for (const item of items) {
    out.push({
      id: item.id,
      text: item.text || (await readFile(path.join(HERE, "prompts", item.file), "utf8")),
      expect: item.expect || "files",
      seed: item.seed || null,
      tool: item.tool || "",
      files: item.files || null,
      git: Boolean(item.git),
      dirty: Boolean(item.dirty),
      image: Boolean(item.image),
      archive: Boolean(item.archive),
      sqlite: Boolean(item.sqlite),
    });
  }
  return out;
}

function runCargo(env, { plain }) {
  const visual = !plain && process.stderr.isTTY;
  return new Promise((resolve, reject) => {
    const child = spawn("cargo", ["run", "--", "--prompt"], {
      cwd: TAURI_DIR,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    const buffers = { stdout: "", stderr: "" };
    let phase = "compiling";
    let current = null;
    let note = "";
    const done = [];
    const started = Date.now();
    let frame = 0;

    const paint = (final = false) => {
      const total = current?.total || done[0]?.total || 0;
      const passed = done.filter((row) => row.ok).length;
      const failed = done.length - passed;
      const width = 28;
      const filled = total ? Math.round((done.length / total) * width) : 0;
      const bar = `${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`;
      const secs = Math.round((Date.now() - started) / 1000);
      const fails = done.filter((row) => !row.ok).slice(-4);
      const lines = [
        `  ${phase}   ${done.length}${total ? `/${total}` : ""}   ${bar}   ${passed} ok   ${failed} fail   ${secs}s`,
        current ? `  now  ${current.id}` : "  now  —",
        current?.prompt ? `       ${current.prompt.slice(0, 72)}` : "",
        ...fails.map((row) => `  fail ${row.id}  ${row.note || "did not finish"}`),
      ].filter((line) => line !== undefined);
      if (!visual) {
        if (final) {
          process.stderr.write(`\n${passed} ok, ${failed} fail, ${secs}s\n`);
          for (const row of fails) process.stderr.write(`fail ${row.id}  ${row.note || "did not finish"}\n`);
        }
        return;
      }
      if (frame) process.stderr.write(`\x1b[${frame}A`);
      for (const line of lines) process.stderr.write(`\x1b[2K${line}\n`);
      frame = lines.length;
    };

    const take = (line) => {
      const head = line.match(/^===\s+(\S+)\s+\((\d+)\/(\d+)\)\s+===$/);
      if (head) {
        current = { id: head[1], n: Number(head[2]), total: Number(head[3]), prompt: "" };
        phase = "running";
        note = "";
        if (!visual) process.stderr.write(`\n[${head[2]}/${head[3]}] ${head[1]}\n`);
        return;
      }
      if (current && !current.prompt && line.trim() && !line.startsWith("sandbox:") && !line.startsWith("model:") && !line.startsWith("shell:")) {
        current.prompt = line.trim();
        return;
      }
      const stats = line.match(/^stats\s.*\s(completed|fail)$/);
      if (stats && current) {
        const ok = stats[1] === "completed";
        done.push({ id: current.id, total: current.total, ok, note });
        if (!visual) process.stderr.write(`${ok ? "ok  " : "fail"} ${current.id}${note ? `  ${note}` : ""}\n`);
        current = null;
        note = "";
        return;
      }
      if (/Timed out|send_chat_message failed|API error|Could not|error\[/.test(line)) {
        note = line.trim().slice(0, 140);
        if (!visual && /error\[|could not compile/i.test(line)) process.stderr.write(`${line}\n`);
      }
      if (
        !visual &&
        /^(Compiling|Finished|Running|Downloading|error:|\[tool\]|\[file\]|sandbox:|model:|shell:)/.test(line)
      ) {
        process.stderr.write(`${line}\n`);
      }
      if (line.startsWith("validation ")) {
        phase = line.includes("ok") ? "done" : "failed";
        if (!visual) process.stderr.write(`${line}\n`);
      }
    };

    const consume = (stream, chunk) => {
      buffers[stream] += chunk.toString();
      const parts = buffers[stream].split(/\r?\n/);
      buffers[stream] = parts.pop() ?? "";
      for (const line of parts) take(line);
      paint();
    };

    child.stdout.on("data", (chunk) => consume("stdout", chunk));
    child.stderr.on("data", (chunk) => consume("stderr", chunk));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      for (const buf of Object.values(buffers)) if (buf) take(buf);
      paint(true);
      if (signal) reject(new Error(`cargo run killed (${signal})`));
      else resolve(code ?? 1);
    });
  });
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  printHelp();
  process.exit(0);
}
const session = await resolveToken({ forceLogin: args.login });
if (args.login && !args.prompt && args.files.length === 0 && !args.ids && args.limit == null) {
  process.exit(0);
}

const prompts = await selectedPrompts(args);
if (!prompts.length) {
  console.error("No prompts selected.");
  process.exit(2);
}
const secret = await buildSecret();
if (!secret && !args.openrouter) {
  console.error(
    "No SHAPE_CLOUD_BUILD_SECRET found. Cloud AI rejects unsigned debug builds.",
  );
  process.exit(2);
}
const openrouterKey = args.openrouter
  ? process.env.OPENROUTER_API_KEY?.trim() ||
    (await envFileValue(path.join(REPO_ROOT, "website", ".env"), "OPENROUTER_API_KEY")) ||
    (await envFileValue(path.join(REPO_ROOT, "server", ".env"), "OPENROUTER_API_KEY"))
  : null;
if (args.openrouter && !openrouterKey) {
  console.error("No OPENROUTER_API_KEY found for --openrouter.");
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const versionDir = path.join(HERE, "runs", `${APP_VERSION}-${stamp}`);
const jail = versionDir;
await mkdir(path.join(versionDir, "prompts"), { recursive: true });
await cp(path.join(HERE, "prompts"), path.join(versionDir, "prompts"), { recursive: true });

const jobs = [];
for (const prompt of prompts) {
  const jobRoot = path.join(versionDir, "jobs", prompt.id);
  const project = path.join(jobRoot, "workspace");
  const logs = path.join(jobRoot, "logs");
  await mkdir(project, { recursive: true });
  await mkdir(logs, { recursive: true });
  if (prompt.seed) {
    const seedDir = path.isAbsolute(prompt.seed)
      ? prompt.seed
      : path.join(HERE, "prompts", prompt.seed);
    await cp(seedDir, project, { recursive: true });
  }
  if (prompt.files) {
    for (const [name, content] of Object.entries(prompt.files)) {
      const dest = path.join(project, name);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, content, "utf8");
    }
  }
  if (prompt.image) {
    await writeFile(
      path.join(project, "dot.png"),
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
  }
  if (prompt.archive) {
    const source = path.join(project, "note.txt");
    await writeFile(source, "hello from the note\n", "utf8");
    spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Compress-Archive -Path '${source.replace(/'/g, "''")}' -DestinationPath '${path.join(project, "bundle.zip").replace(/'/g, "''")}' -Force`,
      ],
      { stdio: "ignore" },
    );
  }
  if (prompt.sqlite) {
    const db = path.join(project, "notes.db");
    spawnSync(
      "python",
      [
        "-c",
        "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('create table notes(id integer primary key, body text)'); c.execute('insert into notes(body) values (?)', ('hello',)); c.commit()",
        db,
      ],
      { stdio: "ignore" },
    );
  }
  if (prompt.git) {
    const git = (args) =>
      spawnSync("git", args, { cwd: project, stdio: "ignore" });
    git(["init"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    git(["add", "."]);
    git(["commit", "-m", "start"]);
    if (prompt.dirty) {
      await writeFile(path.join(project, "note.txt"), "hello from the note\nchanged\n", "utf8");
    }
  }
  const promptFile = path.join(jobRoot, "prompt.txt");
  await writeFile(promptFile, prompt.text, "utf8");
  jobs.push({
    id: prompt.id,
    prompt_file: promptFile,
    project,
    logs,
    expect: prompt.expect,
    tool: prompt.tool || "",
  });
}

const manifestPath = path.join(versionDir, "manifest.json");
const suitePath = path.join(versionDir, "suite.json");
await writeFile(
  manifestPath,
  JSON.stringify({ jail, jobs }, null, 2),
  "utf8",
);
console.error(`version: ${path.relative(HERE, versionDir)}`);
console.error(`jobs: ${jobs.length} (sequential, one sandbox each)`);

const code = await runCargo(
  {
    ...process.env,
    NEXT_PUBLIC_SHAPE_WEBSITE_URL: API_BASE,
    SHAPE_ACCESS_TOKEN: args.openrouter ? "" : session.accessToken,
    SHAPE_CLOUD_BUILD_SECRET: secret || "",
    SHAPE_PROMPT_MANIFEST: manifestPath,
    SHAPE_VALIDATION_JAIL: jail,
    SHAPE_SUITE_SUMMARY: suitePath,
    SHAPE_VALIDATION_OPENROUTER: args.openrouter ? "1" : "0",
    ...(openrouterKey ? { OPENROUTER_API_KEY: openrouterKey } : {}),
  },
  { plain: args.plain },
);
process.exit(code);
