/* Minimal ambient Node 22 types for zero-dependency @agenet/mcp compilation */

declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  stdin: unknown;
  stdout: { write(chunk: string): boolean };
  exit(code?: number): never;
};

declare const Buffer: {
  from(input: Uint8Array | ArrayBuffer): { toString(encoding: 'base64' | 'hex' | 'utf8'): string };
  from(input: string, encoding: 'base64' | 'utf8'): Uint8Array;
};

declare module 'node:crypto' {
  export function createHash(algorithm: 'sha256'): {
    update(data: string | Uint8Array, encoding?: 'utf8'): { digest(enc: 'hex'): string };
  };
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function writeFileSync(
    path: string,
    data: string,
    options?: { encoding?: 'utf8'; mode?: number },
  ): void;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function chmodSync(path: string, mode: number): void;
}

declare module 'node:os' {
  export function homedir(): string;
  export function hostname(): string;
  export function platform(): string;
}

declare module 'node:path' {
  export function dirname(p: string): string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
}

declare module 'node:readline' {
  export interface Interface {
    on(event: 'line', listener: (line: string) => void | Promise<void>): this;
  }
  export function createInterface(options: { input: unknown; crlfDelay?: number }): Interface;
}
