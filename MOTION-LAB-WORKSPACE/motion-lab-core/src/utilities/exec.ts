import { spawn } from 'node:child_process';

export interface ExecResult { stdout: string; stderr: string }

/** Runs a program without a shell. Rejects on non-zero exit with the tail of stderr. */
export const exec = (cmd: string, args: string[], opts: { input?: Uint8Array; onLine?: (l: string) => void; env?: NodeJS.ProcessEnv } = {}) =>
  new Promise<ExecResult>((resolve, reject) => {
    const child = spawn(cmd, args, { env: opts.env ?? process.env });
    let stdout = '';
    let stderr = '';
    let rest = '';
    child.stdout.on('data', (d: Buffer) => { 
      stdout += d;
      if (!opts.onLine) return;
      // A chunk can end mid-line: keep the remainder for the next one.
      const lines = (rest + d).split('\n');
      rest = lines.pop()!;
      lines.filter(Boolean).forEach(opts.onLine);
    });
    child.stderr.on('data', (d: Buffer) => { stderr += d; });
    child.on('error', (e) => reject(new Error(`Cannot run ${cmd}: ${e.message}`)));
    child.on('close', (code) => { if (rest) opts.onLine?.(rest); return code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} exited with ${code}\n${(stderr || stdout).slice(-3000)}`)); });
    if (opts.input) child.stdin.end(opts.input); else child.stdin.end();
  });
