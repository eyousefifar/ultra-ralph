/** Browser E2E runner: build renderer, then Playwright against Vite preview + real engine. */
const args = process.argv.slice(2);
const skipBuild = process.env.SKIP_BUILD === "1" || args.includes("--skip-build");
const playwrightArgs = args.filter((arg) => arg !== "--skip-build");
if (!skipBuild) {
  const build = Bun.spawn(["bun", "run", "build:renderer"], {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
  });
  const code = await build.exited;
  if (code !== 0) process.exit(code);
}
const proc = Bun.spawn(["bun", "x", "playwright", "test", ...playwrightArgs], {
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
});
process.exit(await proc.exited);
