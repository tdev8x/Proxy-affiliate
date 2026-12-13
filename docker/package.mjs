import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const out = join(here, "aff-tool");
const files = new Map();
for (const file of [
  "public/proxyaff.svg", "public/proxyaff-mark.svg",
  "package.json", "package-lock.json", "tsconfig.json", "next.config.ts", "postcss.config.mjs",
  "tailwind.config.ts", ".eslintrc.json", "prisma/schema.prisma", "prisma/seed-config.ts", "docker/bootstrap.ts",
]) files.set(file, file);
const tracked = execFileSync("git", ["ls-files", "-z", "--", "src", "prisma/migrations"], { cwd: root, encoding: "utf8" });
for (const file of tracked.split("\0")) {
  if (/^src\/.*\.(tsx?|css)$/.test(file) || /^prisma\/migrations\/(?:[^/]+\/migration\.sql|migration_lock\.toml)$/.test(file)) {
    files.set(file, file);
  }
}
for (const file of ["Dockerfile", ".dockerignore", "compose.yml", "init.sh", "README.md"]) {
  files.set(file, "docker/" + file);
}
function verifyFolder(dir) {
  if (lstatSync(dir).isSymbolicLink()) throw new Error("Unexpected link " + dir);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) verifyFolder(path);
    else if (!entry.isFile() || !files.has(relative(out, path).replaceAll("\\", "/"))) {
      throw new Error("Unexpected file in output. Preserve it and use a clean directory: " + path);
    }
  }
}
if (existsSync(out)) verifyFolder(out);
for (const [dest, source] of files) {
  const path = resolve(out, dest);
  const original = join(root, source);
  if (!lstatSync(original).isFile()) throw new Error("Missing regular file " + source);
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(original, path);
}
console.log("Deployment files copied", files.size, out);

if (process.argv.includes("--archive")) {
  const staging = join(here, "local");
  const images = join("aff-tool", "images.tar");
  const manifest = JSON.parse(execFileSync("tar", ["-xOf", images, "manifest.json"], { cwd: staging, encoding: "utf8" }));
  const tags = manifest.flatMap(entry => entry.RepoTags ?? []).sort();
  const expected = ["local/proxy-affiliate-init:1.0.0", "local/proxy-affiliate:1.0.0", "postgres:16-alpine", "redis:7-alpine"].sort();
  if (JSON.stringify(tags) !== JSON.stringify(expected)) throw new Error("Unexpected images in images.tar");
  for (const variant of ["source", "linux-amd64"]) {
    const name = "aff-tool-" + variant + ".tar.gz";
    const destination = join(here, name);
    const extra = variant === "source" ? [] : ["-C", staging, "aff-tool/images.tar"];
    execFileSync("tar", ["-czf", destination, "aff-tool", ...extra], { cwd: here });
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(destination)) hash.update(chunk);
    writeFileSync(destination + ".sha256", hash.digest("hex") + "  " + name + "\n");
    console.log("Created", name);
  }
}
