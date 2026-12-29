#!/usr/bin/env node
// Cross-platform dev launcher: runs the API and web dev servers side by side.
// Works on Windows (cmd/PowerShell), macOS and Linux without extra dependencies.
import { spawn } from 'node:child_process';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const targets = ['@restro/api', '@restro/web'];

const children = targets.map((workspace) => {
  // Build one command string (no args array) so Node does not emit DEP0190 when using a shell.
  const child = spawn(`${npm} run dev --workspace ${workspace}`, {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, FORCE_COLOR: process.env.FORCE_COLOR ?? '1' },
  });
  child.on('exit', (code, signal) => {
    if (signal) return;
    if (code !== 0) {
      console.error(`[dev] ${workspace} exited with code ${code}`);
      shutdown(code ?? 1);
    }
  });
  child.on('error', (error) => {
    console.error(`[dev] failed to start ${workspace}:`, error.message);
    shutdown(1);
  });
  return child;
});

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exitCode = code;
  // Give child processes a moment to release the console, then exit.
  const timer = setTimeout(() => process.exit(code), 1500);
  timer.unref();
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try {
    process.on(signal, () => shutdown(0));
  } catch {
    // Signal not supported on this platform.
  }
}
