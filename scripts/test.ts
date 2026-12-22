/** Run contracts/engine tests under Bun, then renderer DOM tests with jsdom. */
const runs: string[][] = [
  ["bun", "test", "./packages", "./engine", "./scripts"],
  ["bun", "test", "./renderer", "--environment=jsdom", "--preload", "./renderer/src/test/setup.ts", "--isolate"],
];

let failed = false;
for (const args of runs) {
  console.log(`$ ${args.join(" ")}`);
  const proc = Bun.spawn(args, {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
  });
  const code = await proc.exited;
  if (code !== 0) failed = true;
}
if (failed) process.exit(1);
