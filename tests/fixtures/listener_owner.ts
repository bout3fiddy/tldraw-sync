// Inherit the observer's pipes. Killing this parent alone sends no signal or EOF to the CLI.
const cli = Bun.spawn([process.execPath, ...process.argv.slice(2)], {
  stdin: 'ignore',
  stdout: 'inherit',
  stderr: 'inherit',
})
process.exit(await cli.exited)
