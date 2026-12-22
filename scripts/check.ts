/** Type-check the workspace with Bun's built-in checker. */
const targets: string[][] = [
  ["bun", "check", "--no-script", "-p", "packages/contracts/tsconfig.json", "--no-pretty"],
  ["bun", "check", "--no-script", "-p", "engine/tsconfig.json", "--no-pretty"],
  ["bun", "check", "--no-script", "-p", "renderer/tsconfig.json", "--no-pretty"],
];

let failed = false;
for (const args of targets) {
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
