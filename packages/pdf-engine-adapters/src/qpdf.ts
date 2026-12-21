import createQpdf from 'qpdf-wasm-esm-embedded';
import { PDFDocument } from 'pdf-lib';

export interface QpdfCheckResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly hasWarnings: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export interface QpdfRepairResult {
  readonly bytes: Uint8Array;
  readonly exitCode: number;
  readonly repaired: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export interface QpdfEncryptOptions {
  readonly userPassword?: string;
  readonly ownerPassword: string;
  readonly keyBits?: 128 | 256;
  readonly permissions?: {
    readonly print?: 'full' | 'low' | 'none';
    readonly modify?: 'all' | 'assembly' | 'form' | 'annotate' | 'none';
    readonly extract?: boolean;
    readonly accessibility?: boolean;
  };
}

export interface QpdfOptimizeOptions {
  readonly linearize?: boolean;
  readonly objectStreams?: 'generate' | 'preserve' | 'disable';
  readonly compressStreams?: boolean;
}

export interface RepairFallbackResult {
  readonly bytes: Uint8Array;
  readonly repairedOnOpen: boolean;
  readonly diagnostics: string[];
}

async function ensureNodeEsmGlobals(): Promise<void> {
  if (
    typeof process !== 'undefined' &&
    Boolean(process.versions?.node) &&
    typeof window === 'undefined'
  ) {
    const g = globalThis as Record<string, unknown>;
    if (typeof g.__dirname === 'undefined' || typeof g.require === 'undefined') {
      const [{ createRequire }, path, { fileURLToPath }] = await Promise.all([
        import('node:module'),
        import('node:path'),
        import('node:url'),
      ]);
      if (typeof g.__dirname === 'undefined') {
        g.__dirname = path.dirname(fileURLToPath(import.meta.url));
      }
      if (typeof g.require === 'undefined') {
        g.require = createRequire(import.meta.url);
      }
    }
  }
}

async function runQpdfCommand(
  inputBytes: Uint8Array,
  buildArgs: (inPath: string, outPath: string) => string[],
  expectOutputFile: boolean
): Promise<{
  exitCode: number;
  outputBytes?: Uint8Array;
  stdout: string;
  stderr: string;
}> {
  await ensureNodeEsmGlobals();
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];

  const isNode =
    typeof process !== 'undefined' &&
    Boolean(process.versions?.node) &&
    typeof window === 'undefined';
  const prevUncaught = isNode ? new Set(process.rawListeners('uncaughtException')) : null;
  const prevUnhandled = isNode ? new Set(process.rawListeners('unhandledRejection')) : null;

  const qpdf = (await createQpdf({
    noInitialRun: true,
    print: (line: string) => stdoutLines.push(line),
    printErr: (line: string) => stderrLines.push(line),
  })) as Awaited<ReturnType<typeof createQpdf>> & {
    FS: {
      writeFile(path: string, data: Uint8Array): void;
      readFile(path: string): Uint8Array;
    };
    callMain(args: string[]): number;
  };

  const inPath = '/input.pdf';
  const outPath = '/output.pdf';
  qpdf.FS.writeFile(inPath, inputBytes);

  const args = buildArgs(inPath, outPath);
  let exitCode = 0;
  try {
    exitCode = qpdf.callMain(args) ?? 0;
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (typeof status === 'number') {
      exitCode = status;
    } else {
      stderrLines.push(err instanceof Error ? err.message : String(err));
      exitCode = 2;
    }
  }

  let outputBytes: Uint8Array | undefined;
  if (expectOutputFile) {
    try {
      const readData = qpdf.FS.readFile(outPath);
      outputBytes = new Uint8Array(readData);
    } catch {
      outputBytes = undefined;
    }
  }

  if (isNode && prevUncaught && prevUnhandled) {
    for (const fn of process.rawListeners('uncaughtException')) {
      if (!prevUncaught.has(fn)) {
        process.removeListener('uncaughtException', fn as NodeJS.UncaughtExceptionListener);
      }
    }
    for (const fn of process.rawListeners('unhandledRejection')) {
      if (!prevUnhandled.has(fn)) {
        process.removeListener('unhandledRejection', fn as NodeJS.UnhandledRejectionListener);
      }
    }
  }

  return {
    exitCode,
    outputBytes,
    stdout: stdoutLines.join('\n'),
    stderr: stderrLines.join('\n'),
  };
}

/**
 * Validates a PDF using `qpdf --check`.
 * Exit code 0 => strictly valid (`ok: true`, `hasWarnings: false`).
 * Exit code 3 => warnings (`ok: false`, `hasWarnings: true`).
 */
export async function qpdfCheck(
  bytes: Uint8Array,
  password?: string
): Promise<QpdfCheckResult> {
  const res = await runQpdfCommand(
    bytes,
    (inPath) => {
      const args = ['--check'];
      if (password !== undefined && password.length > 0) {
        args.push(`--password=${password}`);
      }
      args.push(inPath);
      return args;
    },
    false
  );

  return {
    ok: res.exitCode === 0,
    exitCode: res.exitCode,
    hasWarnings: res.exitCode === 3,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

function rebuildRecoveryXref(bytes: Uint8Array): Uint8Array | null {
  const latin1 = new TextDecoder('latin1').decode(bytes);
  const objRegex = /(?:^|[\r\n])(\d+)\s+(\d+)\s+obj\b/g;
  const objects = new Map<number, { generation: number; offset: number }>();
  let maxObjNum = 0;
  let rootObjNum: number | null = null;
  let rootGen = 0;

  let match: RegExpExecArray | null;
  while ((match = objRegex.exec(latin1)) !== null) {
    const leadLen = match[0].startsWith('\r') || match[0].startsWith('\n') ? 1 : 0;
    const offset = match.index + leadLen;
    const objNum = Number.parseInt(match[1], 10);
    const gen = Number.parseInt(match[2], 10);
    if (Number.isFinite(objNum) && objNum > 0) {
      objects.set(objNum, { generation: gen, offset });
      if (objNum > maxObjNum) maxObjNum = objNum;
    }
  }

  if (objects.size === 0) return null;

  const rootMatch = /\/Root\s+(\d+)\s+(\d+)\s+R/.exec(latin1);
  if (rootMatch) {
    rootObjNum = Number.parseInt(rootMatch[1], 10);
    rootGen = Number.parseInt(rootMatch[2], 10);
  } else {
    for (const [objNum, info] of objects.entries()) {
      const endIdx = latin1.indexOf('endobj', info.offset);
      const body = latin1.slice(info.offset, endIdx > info.offset ? endIdx : info.offset + 512);
      if (/\/Type\s*\/Catalog\b/.test(body)) {
        rootObjNum = objNum;
        rootGen = info.generation;
        break;
      }
    }
  }

  if (rootObjNum === null) return null;

  const lastEndObj = latin1.lastIndexOf('endobj');
  const bodyEnd = lastEndObj >= 0 ? lastEndObj + 'endobj'.length : bytes.byteLength;
  const prefix = bytes.subarray(0, bodyEnd);

  const enc = new TextEncoder();
  const size = maxObjNum + 1;
  const lines: string[] = ['\nxref\n', `0 ${size}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < size; i++) {
    const entry = objects.get(i);
    if (entry) {
      lines.push(
        `${String(entry.offset).padStart(10, '0')} ${String(entry.generation).padStart(5, '0')} n \n`
      );
    } else {
      lines.push('0000000000 65535 f \n');
    }
  }
  const xrefOffset = prefix.byteLength + 1; // +1 for leading \n before xref
  lines.push(`trailer\n<<\n  /Size ${size}\n  /Root ${rootObjNum} ${rootGen} R\n>>\n`);
  lines.push(`startxref\n${xrefOffset}\n%%EOF\n`);

  const suffix = enc.encode(lines.join(''));
  const combined = new Uint8Array(prefix.byteLength + suffix.byteLength);
  combined.set(prefix, 0);
  combined.set(suffix, prefix.byteLength);
  return combined;
}

/**
 * Rewrites and repairs damaged xref/trailer structures using QPDF,
 * falling back to object-scan xref reconstruction for severely truncated PDFs.
 */
export async function qpdfRepair(
  bytes: Uint8Array,
  password?: string
): Promise<QpdfRepairResult> {
  const buildArgs = (inPath: string, outPath: string) =>
    password ? [`--password=${password}`, inPath, outPath] : [inPath, outPath];

  let res = await runQpdfCommand(bytes, buildArgs, true);

  if (!res.outputBytes || res.outputBytes.byteLength === 0 || (res.exitCode !== 0 && res.exitCode !== 3)) {
    const reconstructed = rebuildRecoveryXref(bytes);
    if (reconstructed) {
      res = await runQpdfCommand(reconstructed, buildArgs, true);
    }
  }

  if (!res.outputBytes || res.outputBytes.byteLength === 0 || (res.exitCode !== 0 && res.exitCode !== 3)) {
    throw new Error(
      `QPDF repair failed (exit ${res.exitCode}): ${res.stderr || res.stdout || 'unknown error'}`
    );
  }

  return {
    bytes: res.outputBytes,
    exitCode: res.exitCode,
    repaired: true,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

/**
 * Attempts strict open via pdf-lib + qpdf --check; on xref/trailer failure, repairs via QPDF.
 */
export async function openWithQpdfRepairFallback(
  bytes: Uint8Array,
  password?: string
): Promise<RepairFallbackResult> {
  const diagnostics: string[] = [];
  let needsRepair = false;

  try {
    await PDFDocument.load(bytes, {
      ignoreEncryption: Boolean(password),
      throwOnInvalidObject: true,
    });
  } catch (err) {
    needsRepair = true;
    diagnostics.push(`pdf-lib parse error: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!needsRepair) {
    const check = await qpdfCheck(bytes, password);
    if (!check.ok) {
      needsRepair = true;
      diagnostics.push(`qpdf --check exit ${check.exitCode}: ${check.stderr || check.stdout}`);
    }
  }

  if (!needsRepair) {
    return {
      bytes,
      repairedOnOpen: false,
      diagnostics,
    };
  }

  const repaired = await qpdfRepair(bytes, password);
  if (repaired.stderr) diagnostics.push(repaired.stderr);
  return {
    bytes: repaired.bytes,
    repairedOnOpen: true,
    diagnostics,
  };
}

export async function qpdfEncrypt(
  bytes: Uint8Array,
  options: QpdfEncryptOptions
): Promise<Uint8Array> {
  const userPw = options.userPassword ?? '';
  const ownerPw = options.ownerPassword;
  const bits = String(options.keyBits ?? 256);

  const res = await runQpdfCommand(
    bytes,
    (inPath, outPath) => {
      const args = ['--encrypt', userPw, ownerPw, bits];
      if (options.permissions) {
        if (options.permissions.print) {
          args.push(`--print=${options.permissions.print}`);
        }
        if (options.permissions.modify) {
          args.push(`--modify=${options.permissions.modify}`);
        }
        if (options.permissions.extract !== undefined) {
          args.push(`--extract=${options.permissions.extract ? 'y' : 'n'}`);
        }
        if (options.permissions.accessibility !== undefined) {
          args.push(`--accessibility=${options.permissions.accessibility ? 'y' : 'n'}`);
        }
      }
      args.push('--', inPath, outPath);
      return args;
    },
    true
  );

  if (!res.outputBytes || (res.exitCode !== 0 && res.exitCode !== 3)) {
    throw new Error(`QPDF encrypt failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`);
  }
  return res.outputBytes;
}

export async function qpdfDecrypt(
  bytes: Uint8Array,
  password: string
): Promise<Uint8Array> {
  const res = await runQpdfCommand(
    bytes,
    (inPath, outPath) => [`--password=${password}`, '--decrypt', inPath, outPath],
    true
  );

  if (!res.outputBytes || (res.exitCode !== 0 && res.exitCode !== 3)) {
    throw new Error(`QPDF decrypt failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`);
  }
  return res.outputBytes;
}

export async function qpdfLinearizeAndOptimize(
  bytes: Uint8Array,
  options: QpdfOptimizeOptions = {}
): Promise<Uint8Array> {
  const res = await runQpdfCommand(
    bytes,
    (inPath, outPath) => {
      const args: string[] = [];
      if (options.linearize) args.push('--linearize');
      if (options.objectStreams) args.push(`--object-streams=${options.objectStreams}`);
      if (options.compressStreams !== undefined) {
        args.push(`--compress-streams=${options.compressStreams ? 'y' : 'n'}`);
      }
      args.push(inPath, outPath);
      return args;
    },
    true
  );

  if (!res.outputBytes || (res.exitCode !== 0 && res.exitCode !== 3)) {
    throw new Error(`QPDF optimize failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`);
  }
  return res.outputBytes;
}
